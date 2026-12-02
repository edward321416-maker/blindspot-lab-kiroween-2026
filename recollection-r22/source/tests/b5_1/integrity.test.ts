// B5.1 adversarial regression tests: B5-05 (50-step bound on the executed copy), B5-06 (one B2 report describes one
// input snapshot) and B5-07 (the B4 record hashes the executed script; supplied hashes need the SHA-256 hex shape).
// Test titles start with "B5.1" so that they stay unique next to the historical B0-B4 titles (B5-17).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../helpers/fixtures.ts";
import { B5_1_EVIDENCE_PATH, B51_SCENARIOS, b51EvidenceText, checkB51 } from "../helpers/b5_1-scenarios.ts";

for (const s of B51_SCENARIOS) {
  test(`B5.1 ${s.id} [${s.defect} ${s.kind}] ${s.title}`, () => {
    assert.deepEqual(checkB51(s, s.observe()), []);
  });
}

test("B5.1 scenario set: unique ids, every defect has counterexamples, no pending expectations", () => {
  assert.equal(new Set(B51_SCENARIOS.map((s) => s.id)).size, B51_SCENARIOS.length);
  for (const d of ["B5-05", "B5-06", "B5-07"]) {
    assert.ok(B51_SCENARIOS.some((s) => s.defect === d && s.kind === "COUNTEREXAMPLE"), d);
  }
  assert.equal(JSON.stringify(B51_SCENARIOS.map((s) => [s.preFix, s.expect])).includes("PRE_FIX_PENDING"), false);
});

test("B5.1 input-detach source has no network, filesystem, process, clock, randomness or dynamic code", () => {
  const src = readFileSync(join(ROOT, "src", "validator", "detach.ts"), "utf8");
  assert.doesNotMatch(src, /from "node:|\bfetch\(|\beval\(|new Function|import\(|Date\.now|new Date|Math\.random|process\./);
});

test("B5.1 committed evidence file equals a fresh deterministic build and keeps the B4 baseline", () => {
  const text = readFileSync(join(ROOT, B5_1_EVIDENCE_PATH), "utf8");
  assert.equal(text, b51EvidenceText());
  const e = JSON.parse(text) as { summary: { scenarios: number; pass: number }; b4Baseline: { identical: boolean; committedSha256: string; recordedSha256: string } };
  assert.equal(e.summary.pass, e.summary.scenarios);
  assert.equal(e.b4Baseline.identical, true);
  assert.equal(e.b4Baseline.committedSha256, e.b4Baseline.recordedSha256);
});
