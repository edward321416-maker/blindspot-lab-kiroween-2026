// B1 against the frozen B0 oracle. For every one of the 29 validator cases, the contract layer must emit exactly
// the expected codes that belong to B1, and nothing else. Cases decided by B2 must therefore pass the contract.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONTRACT_CODES, validateSnapshotContract, validateSpecContract } from "../../src/contract/spec.ts";
import { applyPatch, loadBase, loadSnapshot, loadValidatorCases } from "../helpers/fixtures.ts";

const cases = loadValidatorCases();
const b1 = new Set<string>(CONTRACT_CODES);

test("frozen oracle has exactly 29 validator cases with unique ids", () => {
  assert.equal(cases.length, 29);
  assert.equal(new Set(cases.map((c) => c.id)).size, 29);
});

test("frozen base fixtures satisfy the contract", () => {
  assert.deepEqual(validateSpecContract(loadBase("two-object"), { mode: "STANDARD" }).codes, []);
  assert.deepEqual(validateSpecContract(loadBase("one-object"), { mode: "UNIT_SMOKE" }).codes, []);
  assert.deepEqual(validateSnapshotContract(loadSnapshot()).codes, []);
});

for (const c of cases) {
  test(`${c.id} ${c.title}`, () => {
    const spec = applyPatch(loadBase(c.base), c.specPatch);
    const result = validateSpecContract(spec, { mode: c.mode });
    const expected = c.expect.codes.filter((code) => b1.has(code)).sort();
    assert.deepEqual(result.codes, expected, JSON.stringify(result.issues));
    assert.equal(result.ok, expected.length === 0);
    const snap = validateSnapshotContract(applyPatch(loadSnapshot(), c.snapshotPatch));
    assert.deepEqual(snap.codes, [], `${c.id} snapshot patch must stay structurally valid: ${JSON.stringify(snap.issues)}`);
  });
}
