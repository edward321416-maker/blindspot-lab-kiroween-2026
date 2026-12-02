// B2 against the frozen B0 oracle: all 29 cases must match verdict, codes, publishable and publishBlockers exactly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validate } from "../../src/validator/validate.ts";
import { applyPatch, loadBase, loadSnapshot, loadValidatorCases } from "../helpers/fixtures.ts";

const cases = loadValidatorCases();

test("frozen oracle still has exactly 29 validator cases", () => {
  assert.equal(cases.length, 29);
});

for (const c of cases) {
  test(`${c.id} ${c.title}`, () => {
    const spec = applyPatch(loadBase(c.base), c.specPatch);
    const snapshot = applyPatch(loadSnapshot(), c.snapshotPatch);
    const r = validate(spec, snapshot, { mode: c.mode });
    assert.deepEqual(
      { verdict: r.verdict, codes: r.codes, publishable: r.publishable, publishBlockers: r.publishBlockers },
      c.expect,
      JSON.stringify(r.issues),
    );
    assert.equal(r.status.historicallyVerified, false);
  });
}
