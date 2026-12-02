// B5.2: the 32 frozen public developer cases (35_PLANS section 5), run through genuine B1/B2/B3 and the adapter.
// Regression cases only: not a blind or independent human evaluation (ADR-0007).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCaseFile, runCase } from "../helpers/b5_2-cases.ts";

const file = loadCaseFile();
for (const c of file.cases) {
  test(`B5.2 ${c.id} ${c.title}`, () => {
    const { problems } = runCase(c, file);
    assert.deepEqual(problems, [], `${c.id}: ${c.plan}`);
  });
}
