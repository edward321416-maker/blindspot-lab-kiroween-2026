// B3 against the six frozen B0 runtime cases R01–R06. The oracle is read, never rewritten.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareCase, executeCase, loadRuntimeCases } from "../helpers/runtime-cases.ts";

const cases = loadRuntimeCases();

test("frozen oracle has exactly six runtime cases", () => {
  assert.equal(cases.length, 6);
  assert.deepEqual(cases.map((c) => c.id), ["R01", "R02", "R03", "R04", "R05", "R06"]);
});

for (const c of cases) {
  test(`${c.id} ${c.title}`, () => {
    const r = executeCase(c);
    assert.deepEqual(compareCase(c, r), []);
    assert.equal(r.historicallyVerified, false);
    assert.equal(r.publishable, false);
  });
}
