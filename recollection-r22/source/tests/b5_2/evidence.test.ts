// B5.2: the committed evidence equals a fresh deterministic build, and its summary meets the acceptance gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../helpers/fixtures.ts";
import { B5_2_EVIDENCE_PATH, b52EvidenceText } from "../helpers/b5_2-evidence.ts";

test("B5.2 committed evidence file equals a fresh deterministic build", () => {
  const text = readFileSync(join(ROOT, B5_2_EVIDENCE_PATH), "utf8");
  assert.equal(text, b52EvidenceText());
});

test("B5.2 evidence: 32/32 frozen cases, no false allow, no unexpected false block, consistent genuine route", () => {
  const e = JSON.parse(b52EvidenceText()) as {
    summary: { total: number; pass: number; falseAllows: number; unexpectedFalseBlocks: string[]; knownFalseBlocks: string[] };
    demo: { sourceDigestChangedOnMutation: boolean; restoreIsNotApproval: boolean };
    route: { consistent: boolean; adapterKind: string };
  };
  assert.equal(e.summary.total, 32);
  assert.equal(e.summary.pass, 32);
  assert.equal(e.summary.falseAllows, 0);
  assert.deepEqual(e.summary.unexpectedFalseBlocks, []);
  assert.deepEqual(e.summary.knownFalseBlocks, ["D05"]);
  assert.equal(e.demo.sourceDigestChangedOnMutation, true);
  assert.equal(e.demo.restoreIsNotApproval, true);
  assert.equal(e.route.consistent, true);
  assert.equal(e.route.adapterKind, "DEMO_PREVIEW");
});
