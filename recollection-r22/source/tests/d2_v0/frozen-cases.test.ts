// D2-V0 guard: the 24 developer cases and their scenario inputs were frozen before viewer code (ADR-0008).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, ROOT } from "../helpers/fixtures.ts";

test("D2-V0 frozen case and scenario files match the pre-implementation manifest", () => {
  const m = readJson("reports/evidence/D2_V0_CASES_FROZEN_MANIFEST.json") as { sourceRevision: string; files: Record<string, string> };
  assert.equal(m.sourceRevision, "c02ac7caee1eb163d5ed24b108605c6bb89f5cb0");
  const entries = Object.entries(m.files);
  assert.equal(entries.length, 7);
  for (const [rel, expected] of entries) assert.equal(createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex"), expected, rel);
});

test("D2-V0 registry holds exactly 24 cases T01-T06, S01-S06, L01-L06, U01-U06", () => {
  const c = readJson("tests/fixtures/d2_v0/D2_V0_CASES.json") as { cases: { id: string; group: string; layer: string }[] };
  const expected = ["T", "S", "L", "U"].flatMap((g) => Array.from({ length: 6 }, (_, i) => `${g}0${i + 1}`));
  assert.deepEqual(c.cases.map((x) => x.id), expected);
  for (const x of c.cases) {
    assert.equal(x.group, x.id[0]);
    assert.ok(["node", "browser", "node+browser"].includes(x.layer), x.id);
  }
});
