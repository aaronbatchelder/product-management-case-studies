import assert from "node:assert/strict";
import { test } from "node:test";

import type { CaseStudy } from "../src/lib/types";
import { parseSubmission, toCaseStudy } from "./process-submission";

const valid = { title: "A title", url: "https://a.test/post", category: "pivots" };
const body = (data: object) => "Intro\n\n```json\n" + JSON.stringify(data, null, 2) + "\n```\n";

test("keeps code-like text as plain data", () => {
  const title = 'x"}; require("child_process").execSync("id"); `$(id)` ${{ github.token }}';
  assert.equal(parseSubmission(body({ ...valid, title })).title, title);
});

test("uses the form's own JSON block, not one in the free text", () => {
  const fake = body({ ...valid, title: "Fake" });
  assert.equal(parseSubmission(fake + body(valid)).title, "A title");
});

test("rejects bad input", () => {
  for (const bad of [
    { url: "javascript:alert(1)" },
    { url: "nope" },
    { category: "made-up" },
    { format: "exe" },
    { title: "" },
    { title: { a: 1 } },
    { title: "x".repeat(201) },
  ]) assert.throws(() => parseSubmission(body({ ...valid, ...bad })), JSON.stringify(bad));
  assert.throws(() => parseSubmission("no json here"));
});

test("rejects duplicate URLs and keeps slugs unique", () => {
  const first = toCaseStudy(parseSubmission(body(valid)), []);
  const all: CaseStudy[] = [first];
  assert.throws(() => toCaseStudy(parseSubmission(body({ ...valid, url: "https://a.test/post/?x=1" })), all));
  const second = toCaseStudy(parseSubmission(body({ ...valid, url: "https://a.test/other" })), all);
  assert.equal(second.slug, "a-title-1");
});
