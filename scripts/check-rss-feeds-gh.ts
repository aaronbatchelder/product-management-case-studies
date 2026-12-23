/**
 * RSS monitor for GitHub Actions. Finds likely case studies and adds them to
 * src/data/case-studies.json for review in a single rolling pull request.
 *
 * Run with: npx tsx scripts/check-rss-feeds-gh.ts
 *
 * Optional environment:
 *   PENDING_DIR   folder holding case-studies.json and rss-seen.json from the open PR
 *   PR_BODY_FILE  where to write the pull request description
 */

import * as fs from "fs";
import * as path from "path";

import {
  guessCategory,
  guessFormat,
  isRecent,
  matchCaseStudy,
  mergeCandidates,
  normalizeUrl,
  parseFeed,
  type FeedItem,
} from "../src/lib/rss-filter";
import { RSS_SOURCES, type RSSSource } from "../src/lib/rss-sources";
import type { CaseStudy } from "../src/lib/types";

const DATA_DIR = path.join(process.cwd(), "src/data");
const CASE_STUDIES_FILE = path.join(DATA_DIR, "case-studies.json");
const SEEN_FILE = path.join(DATA_DIR, "rss-seen.json");
const { PENDING_DIR, PR_BODY_FILE } = process.env;

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf-8"));

function readPending<T>(name: string): T[] {
  const file = PENDING_DIR && path.join(PENDING_DIR, name);
  return file && fs.existsSync(file) ? readJson<T[]>(file) : [];
}

function warn(message: string) {
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${message}` : `  ⚠ ${message}`);
}

async function fetchFeed(source: RSSSource): Promise<FeedItem[] | null> {
  try {
    const response = await fetch(source.feedUrl, {
      headers: { "User-Agent": "ProductCaseStudies/1.0 (RSS Monitor)" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const items = parseFeed(await response.text());
    if (items.length === 0) throw new Error("no items in feed");
    return items;
  } catch (error) {
    warn(`${source.name}: ${(error as Error).message} (${source.feedUrl})`);
    return null;
  }
}

function toSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")
    .substring(0, 80)
    .replace(/^-|-$/g, "");
}

function toCaseStudy(item: FeedItem, source: RSSSource): CaseStudy {
  const now = new Date();
  const published = item.pubDate ? new Date(item.pubDate) : now;
  return {
    id: `cs-${now.getTime()}-${Math.random().toString(36).substring(2, 9)}`,
    slug: toSlug(item.title),
    title: item.title,
    url: item.link,
    category: guessCategory(item.title, source.category),
    tags: [],
    description: item.description?.substring(0, 300) ?? "",
    datePublished: (Number.isNaN(published.getTime()) ? now : published)
      .toISOString()
      .split("T")[0],
    source: source.name,
    format: guessFormat(item.title),
    company: "Various",
    createdAt: now.toISOString(),
    access: "free",
  };
}

/** Feed text is untrusted: stop it breaking the table, adding links or pinging people. */
const escapeCell = (text: string) =>
  text.replace(/[\\`*_[\]<>|#]/g, "\\$&").replace(/@/g, "@\u200b");

function prBody(entries: CaseStudy[]): string {
  const rows = entries.map(
    (s) =>
      `| ${escapeCell(s.title)} | ${escapeCell(s.source)} | ${s.datePublished} | ${escapeCell(s.category)} | <${encodeURI(decodeURI(s.url)).replace(/[|<>]/g, "")}> |`
  );
  return [
    `**${entries.length}** case study candidates to review. The bot updates this one PR rather than opening new ones.`,
    "",
    "| Title | Source | Published | Category | Link |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "**To review:** edit `src/data/case-studies.json` on this branch, then merge.",
    "",
    "- **Keep:** leave the entry in, and fix its category, company and tags.",
    "- **Reject:** delete the entry. It stays in `src/data/rss-seen.json`, so it won't come back.",
    "- **Reject all:** delete every entry and still merge. If you close the PR instead, they will be proposed again.",
    "",
    "Edits to those two files are kept when the bot updates this branch. Changes to other files are not.",
    "",
  ].join("\n");
}

async function main() {
  // Fail rather than carry on if this can't be read: we are about to overwrite it.
  const published = readJson<CaseStudy[]>(CASE_STUDIES_FILE);
  const seen = fs.existsSync(SEEN_FILE) ? readJson<string[]>(SEEN_FILE) : [];

  console.log(`Checking ${RSS_SOURCES.length} feeds...`);
  const feeds = await Promise.all(RSS_SOURCES.map(fetchFeed));
  if (feeds.every((items) => items === null)) throw new Error("Every feed failed");

  const found: CaseStudy[] = [];
  const reasons = new Map<string, string>();
  feeds.forEach((items, i) => {
    for (const item of items ?? []) {
      const reason = isRecent(item.pubDate) && matchCaseStudy(item, RSS_SOURCES[i]);
      if (!reason) continue;
      found.push(toCaseStudy(item, RSS_SOURCES[i]));
      reasons.set(normalizeUrl(item.link), reason);
    }
  });

  const result = mergeCandidates({
    published,
    seen,
    pending: readPending<CaseStudy>("case-studies.json"),
    pendingSeen: readPending<string>("rss-seen.json"),
    found,
  });

  const slugs = new Set([...published, ...result.entries].map((s) => s.slug));
  const used = new Set(published.map((s) => s.slug));
  for (const entry of result.entries) {
    const base = entry.slug || "case-study";
    let slug = base;
    for (let n = 2; used.has(slug) || (slug !== base && slugs.has(slug)); n++) slug = `${base}-${n}`;
    entry.slug = slug;
    used.add(slug);
  }

  console.log(`${result.added.length} new, ${result.entries.length} awaiting review`);
  for (const s of result.added) {
    console.log(`  • ${s.title} [${s.source}] (${reasons.get(normalizeUrl(s.url))})`);
  }

  if (result.entries.length > 0) {
    fs.writeFileSync(
      CASE_STUDIES_FILE,
      JSON.stringify([...published, ...result.entries], null, 2)
    );
  }
  if (result.seen.length !== seen.length) {
    fs.writeFileSync(SEEN_FILE, JSON.stringify(result.seen, null, 2) + "\n");
  }
  if (PR_BODY_FILE) fs.writeFileSync(PR_BODY_FILE, prBody(result.entries));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
