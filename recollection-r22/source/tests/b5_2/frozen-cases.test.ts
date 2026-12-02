// B5.2 guard: the 32 preregistered cases (35_PLANS section 5) were frozen before the adapter existed (ADR-0007).
// Their fixtures, expected decisions and harness must match the manifest byte for byte; edits need a new ADR.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, ROOT } from "../helpers/fixtures.ts";

const MANIFEST = "reports/evidence/B5_2_CASES_FROZEN_MANIFEST.json";
const CASES = "tests/fixtures/b5_2/cases.json";

test("B5.2 frozen case files match the pre-implementation manifest", () => {
  const manifest = readJson(MANIFEST) as { files: Record<string, string> };
  const entries = Object.entries(manifest.files);
  assert.ok(entries.length >= 8, "manifest lists the frozen case files");
  for (const [rel, expected] of entries) {
    const actual = createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex");
    assert.equal(actual, expected, rel);
  }
});

test("B5.2 registry holds exactly the 32 planned cases S01-S08, E01-E08, R01-R08, D01-D08", () => {
  const file = readJson(CASES) as { policyVersion: string; cases: { id: string; group: string; expect: { kind: string; requiredCodes: unknown } }[] };
  assert.equal(file.policyVersion, "visitor-output-0.1");
  const expected = ["S", "E", "R", "D"].flatMap((g) => Array.from({ length: 8 }, (_, i) => `${g}0${i + 1}`));
  assert.deepEqual(file.cases.map((c) => c.id), expected);
  for (const c of file.cases) {
    assert.equal(c.group, c.id[0], c.id);
    assert.ok(["DEMO_PREVIEW", "NEEDS_REVIEW", "BLOCKED"].includes(c.expect.kind), c.id);
    assert.ok(Array.isArray(c.expect.requiredCodes), c.id);
    if (c.expect.kind !== "DEMO_PREVIEW") assert.ok((c.expect.requiredCodes as unknown[]).length > 0, `${c.id} names the reason it is held`);
  }
});
