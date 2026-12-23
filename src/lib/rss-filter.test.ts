import assert from "node:assert/strict";
import { test } from "node:test";

import { guessCategory, guessFormat, isRecent, matchCaseStudy, mergeCandidates, parseFeed } from "./rss-filter";

const match = (title: string, description = "", caseStudiesOnly = false) =>
  matchCaseStudy({ title, link: "https://x.test", description }, { caseStudiesOnly });

test("accepts titles about what a named company did", () => {
  for (const title of [
    "How Gamma pulled off their AI pivot | Jon Noronha",
    "How Supabase became the essential infrastructure for the AI era",
    "How Claude Is Building A Unique Growth Engine Out of User-Created Apps",
    "The new entry point: Why Atlassian Acquired The Browser Company",
    "Parsing “Can” from “Should”: How Netflix's Product Team Got Thousands of Creatives to Use AI",
  ]) assert.ok(match(title), title);
});

test("rejects posts the old filter kept proposing", () => {
  for (const title of [
    "Weekly Dose of Optimism #224",
    "Vivian Midha Shen and Raphael Schaad Join YC as General Partners",
    "Announcing YC Top Companies 2026",
    "35 premium tools free for a year",
    "Your Growth Chart Is Lying to You",
    "I Killed Our Blog and Built a Lab",
    "How To Navigate The AI Distribution Shift",
    "How I built a tracker",
    "How Alex Lee became the first engineer at Magic Patterns",
    "How David Mount became employee #2 (for the second time) at 10x Science",
    "Partnering with Whop: Bet on Yourself",
  ]) assert.equal(match(title), null, title);
});

test("case study publications skip matching but not title exclusions", () => {
  assert.ok(match("Audible: Build seamless purchase experiences", "", true));
  assert.equal(match("Webinar: onboarding", "", true), null);
});

test("ignores old items", () => {
  const now = Date.parse("2026-12-22");
  assert.ok(isRecent("Fri, 04 Dec 2026 02:30:00 GMT", now));
  assert.ok(!isRecent("Tue, 16 Sep 2025 18:25:00 GMT", now));
});

test("parses RSS and Atom, decoding entities", () => {
  const [rss, atom] = parseFeed(
    `<item><title><![CDATA[Who&#8217;s &amp; why it&apos;s]]></title><link>https://a.test/1</link><description>&lt;p&gt;Hi&lt;/p&gt;</description></item>
     <entry><title type="html">Two</title><link rel="alternate" href="https://a.test/2"/><updated>2026-12-01</updated></entry>`
  );
  assert.equal(rss.title, "Who’s & why it's");
  assert.equal(rss.description, "Hi");
  assert.equal(atom.link, "https://a.test/2");
});

test("keeps reviewer edits, remembers rejections, adds only new items", () => {
  const s = (id: string, title = id) => ({ url: `https://a.test/${id}`, title });
  const result = mergeCandidates({
    published: [s("live")],
    seen: ["a.test/old-reject"],
    pending: [s("live"), s("removed-from-master"), s("kept", "edited title")],
    pendingSeen: ["a.test/old-reject", "a.test/kept", "a.test/deleted-in-pr"],
    found: ["live", "old-reject", "kept", "deleted-in-pr", "new", "new"].map((id) => s(id)),
  });
  assert.deepEqual(result.entries.map((e) => e.title), ["edited title", "new"]);
  assert.deepEqual(result.added.map((e) => e.title), ["new"]);
  assert.ok(result.seen.includes("a.test/deleted-in-pr"));
});

test("doesn't bring back entries a maintainer removed from master", () => {
  const s = (id: string) => ({ url: `https://a.test/${id}`, title: id });
  const result = mergeCandidates({
    published: [s("kept")],
    seen: [],
    pending: [s("kept"), s("removed"), s("old-url"), s("candidate")],
    pendingSeen: ["a.test/candidate"],
    found: [],
  });
  assert.deepEqual(result.entries.map((e) => e.title), ["candidate"]);
});

test("guesses a category from the title, else uses the source default", () => {
  const cases: [string, string][] = [
    ["How Metaview hit 90% AI adoption company-wide | Nick Mayhew", "change-management"],
    ["How to Overcharge Customers Without Them Complaining (or Noticing)", "pricing-monetization"],
    ["Why Granola's Lack of Onboarding Backfires When You Test It", "onboarding-activation"],
    ["Google is cooking: Inside DeepMind’s non-stop push to win the frontier", "ai-ml-product"],
    ["How Halter moves cattle with sound", "platform-strategy"],
  ];
  for (const [title, want] of cases) assert.equal(guessCategory(title, "platform-strategy"), want, title);
});

test("spots podcast episodes by the guest name after a pipe", () => {
  assert.equal(guessFormat("How Metaview hit 90% AI adoption company-wide | Nick Mayhew"), "podcast");
  assert.equal(guessFormat("How Halter moves cattle with sound"), "article");
  assert.equal(guessFormat("Pricing | a guide"), "article");
});
