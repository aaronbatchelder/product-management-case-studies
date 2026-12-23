import type { RSSSource } from "./rss-sources";

export interface FeedItem {
  title: string;
  link: string;
  pubDate?: string;
  description?: string;
}

/** Ignore anything older than this, so a newly added feed can't dump its archive. */
export const MAX_AGE_DAYS = 90;

// Recurring columns, funding news and housekeeping posts. Matched on the title only.
const EXCLUDED_TITLES: RegExp[] = [
  /\bweekly dose\b/i,
  /\bcharts of the (week|break)\b/i,
  /\bcommunity wisdom\b/i,
  /\bhow i ai\b/i,
  /^(partnering with|investing in|congratulations|introducing|announcing|welcome)\b/i,
  /\bjoins? (yc|sequoia|a16z|us)\b/i,
  /\b(?:founding|first) (?:engineer|researcher|designer|operations|hire)\b/i, // career stories
  /\b(?:employee|engineer) #\d/i,
  /\b(roundup|book review|webinar|job posting|career advice|interview questions)\b/i,
];

const ACTION =
  "(?:builds?|built|building|grew|grows?|growing|scaled|scales|scaling|achieved|became|" +
  "hit|reached|pulled off|launched|turned|won|wins|beat|doubled|tripled|increased|reduced|" +
  "cut|fixed|got|gets|moves|makes|made|keeps|uses|used|acquired|pivoted)";

// Deliberately case-sensitive on the subject: "How Gamma pulled off..." names a
// company, "how to build..." and "How I built..." do not.
const NAMED_SUBJECT = "(?!(?:To|I|We|You|Your|My|Our|The|A|An|AI|This|It|They|Many|Much|Small)\\b)[A-Z0-9]";
const HOW_SUBJECT = new RegExp(`\\b[Hh]ow ${NAMED_SUBJECT}`);
const HOW_ACTION = new RegExp(`\\bhow [^.?!|]{0,60}?\\b${ACTION}\\b`, "i");
const WHY_COMPANY = new RegExp(`\\b[Ww]hy ${NAMED_SUBJECT}[^.?!|]{0,40}?\\b[Aa]cquired\\b`);
const INSIDE_COMPANY = /\b[Ii]nside [A-Z][\w.&-]*(?: [A-Z][\w.&-]*){0,3}['’]s?\b/;

const ANYWHERE: RegExp[] = [
  /\bcase study\b/i,
  /\bbehind the scenes at\b/i,
  /\bdeep dive (?:on|into) [A-Z]/,
  /\bpath to product[- ]market fit\b/i,
  /\bthe story of how\b/i,
  /\bfounding story\b/i,
  /\bfrom \$?\d[\d,.]*[KMB]? to \$?\d/i,
];

/** Returns why an item looks like a case study, or null if it doesn't. */
export function matchCaseStudy(
  item: FeedItem,
  source: Pick<RSSSource, "caseStudiesOnly">
): string | null {
  const { title } = item;
  if (EXCLUDED_TITLES.some((re) => re.test(title))) return null;
  if (source.caseStudiesOnly) return "case study publication";

  if (HOW_SUBJECT.test(title) && HOW_ACTION.test(title)) {
    return "title: how a company did something";
  }
  if (WHY_COMPANY.test(title)) return "title: why a company acquired";
  if (INSIDE_COMPANY.test(title)) return "title: inside a company";

  // Only title and description. Full article bodies match almost any pattern.
  const text = `${title}. ${item.description ?? ""}`;
  const hit = ANYWHERE.map((re) => text.match(re)).find(Boolean);
  return hit ? `mentions "${hit[0]}"` : null;
}

export function isRecent(pubDate: string | undefined, now = Date.now()): boolean {
  const time = pubDate ? Date.parse(pubDate) : NaN;
  // Undated items get the benefit of the doubt; the seen list stops repeats.
  return Number.isNaN(time) || now - time <= MAX_AGE_DAYS * 86_400_000;
}

export function normalizeUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return `${hostname}${pathname.replace(/\/$/, "")}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

function cleanText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (whole, code: string) => {
      const n = /^x/i.test(code) ? parseInt(code.slice(1), 16) : Number(code);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  const matches = Array.from(xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi));
  for (const [, , body] of matches) {
    const get = (name: string) =>
      body.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"))?.[1];
    const title = get("title");
    const link = get("link") ?? body.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1];
    if (!title || !link) continue;
    items.push({
      title: cleanText(title),
      link: cleanText(link),
      pubDate: (get("pubDate") ?? get("published") ?? get("updated"))?.trim(),
      description: cleanText(get("description") ?? get("summary") ?? ""),
    });
  }
  return items;
}

interface Entry {
  url: string;
}

/**
 * Works out what the review PR should contain.
 *
 * `pending*` come from the PR that is already open, if any. Bot entries still in it
 * are kept as the reviewer left them. An entry the reviewer deleted is still in
 * `pendingSeen`, so it counts as rejected and is not proposed again.
 */
export function mergeCandidates<T extends Entry>(input: {
  published: T[];
  seen: string[];
  pending: T[];
  pendingSeen: string[];
  found: T[];
}): { entries: T[]; seen: string[]; added: T[] } {
  const publishedUrls = new Set(input.published.map((s) => normalizeUrl(s.url)));
  const masterSeen = new Set(input.seen);
  // Only carry over what the bot itself proposed. The rest of the PR's copy of
  // the file is just master as it was, and may include entries since removed.
  const proposed = new Set(input.pendingSeen);
  const carried = input.pending.filter((s) => {
    const url = normalizeUrl(s.url);
    return proposed.has(url) && !publishedUrls.has(url) && !masterSeen.has(url);
  });

  const known = new Set(
    input.seen.concat(
      input.pendingSeen,
      input.published.map((s) => normalizeUrl(s.url)),
      carried.map((s) => normalizeUrl(s.url))
    )
  );
  const added = input.found.filter((s) => {
    const url = normalizeUrl(s.url);
    if (known.has(url)) return false;
    known.add(url);
    return true;
  });

  const entries = [...carried, ...added];
  const seen = new Set(
    input.seen.concat(input.pendingSeen, entries.map((s) => normalizeUrl(s.url)))
  );
  return { entries, seen: Array.from(seen).sort(), added };
}

// First match wins, so the more specific topics come first. Anything else keeps
// the source's default category.
const CATEGORY_RULES: [string, RegExp][] = [
  ["change-management", /\b(?:company|org)[- ]wide\b|\btransform(?:ation|ing)\b|\bre-?orgs?\b|\boperating model\b|\bchange management\b|\bbuy-in\b|\bstakeholders?\b/i],
  ["pricing-monetization", /\bpric(?:e|es|ing)\b|\bovercharg|\bmonetiz|\bfees?\b|\bpaywalls?\b/i],
  ["onboarding-activation", /\bonboarding\b|\bsign[- ]?ups?\b|\bactivation\b|\bfirst[- ]run\b/i],
  ["retention-engagement", /\bretention\b|\bchurn\b|\bengagement\b/i],
  ["ai-ml-product", /\bAI\b|\bLLMs?\b|\bmachine learning\b|\bDeepMind\b|\bOpenAI\b|\bAnthropic\b/],
];

export function guessCategory(title: string, fallback: string): string {
  return CATEGORY_RULES.find(([, re]) => re.test(title))?.[0] ?? fallback;
}

// Lenny's and others title podcast episodes "Topic | Guest Name".
const PODCAST_TITLE = /\s\|\s[A-Z][\w.'’-]*(?:\s[A-Z][\w.'’-]*){1,3}\s*$/;

export function guessFormat(title: string): "article" | "podcast" {
  return PODCAST_TITLE.test(title) ? "podcast" : "article";
}
