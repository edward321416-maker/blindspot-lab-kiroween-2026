// Writes reports/evidence/B2_VALIDATOR_EVIDENCE.json: per-case B2 results against the frozen oracle.
// Deterministic: no timestamps, no environment data. Run: node tools/b2-evidence.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../src/contract/jcs.ts";
import { CONTRACT_CODES } from "../src/contract/spec.ts";
import { VALIDATOR_VERSION, validate } from "../src/validator/validate.ts";
import { applyPatch, loadBase, loadSnapshot, loadValidatorCases, ROOT } from "../tests/helpers/fixtures.ts";

const b1 = new Set<string>(CONTRACT_CODES);
const cases = loadValidatorCases().map((c) => {
  const r = validate(applyPatch(loadBase(c.base), c.specPatch), applyPatch(loadSnapshot(), c.snapshotPatch), { mode: c.mode });
  const actual = { verdict: r.verdict, codes: r.codes, publishable: r.publishable, publishBlockers: r.publishBlockers };
  const owner = c.expect.codes.length === 0 ? "VALID" : c.expect.codes.every((x) => b1.has(x)) ? "B1" : "B2";
  return {
    id: c.id, mode: c.mode, decidedBy: owner, expected: c.expect, actual, status: r.status, reportSha256: r.reportSha256,
    result: JSON.stringify(actual) === JSON.stringify(c.expect) ? "PASS" : "FAIL",
  };
});
const count = (owner: string): number => cases.filter((x) => x.decidedBy === owner).length;
const report = {
  stage: "B2",
  validatorVersion: VALIDATOR_VERSION,
  scope: "Evidence-bound semantic validator on a B1-valid spec and a trusted synthetic snapshot. No runtime, no publishing.",
  limits: ["historicallyVerified is always false", "synthetic data only", "TYPECHECK_NOT_RUN"],
  summary: {
    cases: cases.length,
    pass: cases.filter((x) => x.result === "PASS").length,
    decidedByB1Codes: count("B1"),
    decidedByB2Codes: count("B2"),
    validCases: count("VALID"),
  },
  cases,
};
const text = JSON.stringify(report, null, 2) + "\n";
writeFileSync(join(ROOT, "reports", "evidence", "B2_VALIDATOR_EVIDENCE.json"), text, "utf8");
console.log("B2 evidence", report.summary, "sha256", sha256Hex(text));
