/**
 * Adds an approved submission issue to src/data/case-studies.json.
 * Run by .github/workflows/process-submission.yml.
 *
 * The issue body is written by the public. Read it from the environment and
 * treat it as data: never paste it into a workflow script.
 */

import * as fs from "fs";
import * as path from "path";

import { CATEGORIES, type CaseStudy, type Format } from "../src/lib/types";

const FORMATS: Format[] = ["article", "video", "pdf", "podcast", "slides"];

export interface Submission {
  title: string;
  url: string;
  category: string;
  format: Format;
  company: string;
  description: string;
}

function text(value: unknown, field: string, max: number, fallback?: string): string {
  const clean = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!clean && fallback === undefined) throw new Error(`Missing ${field}`);
  if (clean.length > max) throw new Error(`${field} is longer than ${max} characters`);
  return clean || fallback || "";
}

export function parseSubmission(body: string): Submission {
  // The form puts its JSON last, after free text that could contain a fake block.
  const blocks = Array.from(body.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g));
  if (blocks.length === 0) throw new Error("No JSON block in the issue body");
  const data = JSON.parse(blocks[blocks.length - 1][1]);

  const url = new URL(text(data.url, "url", 2000));
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("url must be http or https");
  }
  const category = text(data.category, "category", 100);
  if (!CATEGORIES.some((c) => c.slug === category)) throw new Error("Unknown category");
  const format = text(data.format, "format", 20, "article") as Format;
  if (!FORMATS.includes(format)) throw new Error("Unknown format");

  return {
    title: text(data.title, "title", 200),
    url: url.href,
    category,
    format,
    company: text(data.company, "company", 100, "Various"),
    description: text(data.description, "description", 2000, ""),
  };
}

function normalizeUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return `${hostname}${pathname.replace(/\/$/, "")}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

export function toCaseStudy(submission: Submission, existing: CaseStudy[]): CaseStudy {
  const url = normalizeUrl(submission.url);
  if (existing.some((s) => normalizeUrl(s.url) === url)) {
    throw new Error("This URL is already in the database");
  }

  const base =
    submission.title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/[\s-]+/g, "-")
      .substring(0, 80)
      .replace(/^-|-$/g, "") || "case-study";
  let slug = base;
  for (let n = 1; existing.some((s) => s.slug === slug); n++) slug = `${base}-${n}`;

  const now = new Date();
  return {
    id: `cs-${now.getTime()}-${Math.random().toString(36).substring(2, 9)}`,
    slug,
    title: submission.title,
    url: submission.url,
    category: submission.category,
    tags: [],
    description: submission.description,
    datePublished: now.toISOString().split("T")[0],
    source: "Community Submission",
    format: submission.format,
    company: submission.company,
    createdAt: now.toISOString(),
    access: "free",
  };
}

function main() {
  const file = path.join(process.cwd(), "src/data/case-studies.json");
  const existing: CaseStudy[] = JSON.parse(fs.readFileSync(file, "utf-8"));
  const study = toCaseStudy(parseSubmission(process.env.ISSUE_BODY ?? ""), existing);
  fs.writeFileSync(file, JSON.stringify([...existing, study], null, 2));
  console.log(`Added ${study.slug}`);
}

if (process.env.ISSUE_BODY !== undefined) main();
