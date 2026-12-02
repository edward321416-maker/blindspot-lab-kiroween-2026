// D2-V1A guard: the 24 acceptance cases and the trusted editorial fixture were frozen before implementation (ADR-0009).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, ROOT } from "../helpers/fixtures.ts";

test("D2-V1A frozen cases and editorial fixture match the pre-implementation manifest; earlier manifests unchanged", () => {
  const m = readJson("reports/evidence/D2_V1A_CASES_FROZEN_MANIFEST.json") as { sourceRevision: string; files: Record<string, string> };
  assert.equal(m.sourceRevision, "cadfc12508231881e7755b20850e597b6ca17ede");
  for (const [rel, expected] of Object.entries(m.files)) assert.equal(createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex"), expected, rel);
  assert.ok(Object.keys(m.files).length >= 8);
});

test("D2-V1A registry holds exactly 24 cases Q01-Q06, E01-E06, R01-R06, U01-U06", () => {
  const c = readJson("tests/fixtures/d2_v1a/D2_V1A_CASES.json") as { cases: { id: string; group: string }[] };
  assert.deepEqual(c.cases.map((x) => x.id), ["Q", "E", "R", "U"].flatMap((g) => Array.from({ length: 6 }, (_, i) => `${g}0${i + 1}`)));
  for (const x of c.cases) assert.equal(x.group, x.id[0]);
});
