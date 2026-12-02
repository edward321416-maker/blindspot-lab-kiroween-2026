// Writes reports/evidence/B1_CONTRACT_EVIDENCE.json: per-case B1 results against the frozen oracle.
// Deterministic: no timestamps, no environment data. Run: node tools/b1-evidence.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize, JcsError, sha256Hex } from "../src/contract/jcs.ts";
import { CONTRACT_CODES, validateSnapshotContract, validateSpecContract } from "../src/contract/spec.ts";
import { applyPatch, loadBase, loadSnapshot, loadValidatorCases, readJson, ROOT } from "../tests/helpers/fixtures.ts";

const b1 = new Set<string>(CONTRACT_CODES);
const validator = loadValidatorCases().map((c) => {
  const r = validateSpecContract(applyPatch(loadBase(c.base), c.specPatch), { mode: c.mode });
  const expectedB1 = c.expect.codes.filter((x) => b1.has(x)).sort();
  const deferred = c.expect.codes.filter((x) => !b1.has(x)).sort();
  const snapshotOk = validateSnapshotContract(applyPatch(loadSnapshot(), c.snapshotPatch)).ok;
  return {
    id: c.id, mode: c.mode, oracleVerdict: c.expect.verdict, expectedB1Codes: expectedB1, actualB1Codes: r.codes,
    deferredToB2: deferred, snapshotContractOk: snapshotOk,
    result: JSON.stringify(expectedB1) === JSON.stringify(r.codes) && snapshotOk ? "PASS" : "FAIL",
  };
});

interface Vector { id: string; input: string; canonical?: string; sha256?: string; error?: string }
const jcs = (readJson("tests/fixtures/oracle/jcs-vectors.json") as { vectors: Vector[] }).vectors.map((v) => {
  let actual: string;
  try {
    const c = canonicalize(JSON.parse(v.input));
    actual = v.error === undefined && c === v.canonical && sha256Hex(c) === v.sha256 ? "MATCH" : "MISMATCH";
  } catch (e) {
    actual = e instanceof JcsError && e.code === v.error ? "MATCH" : "MISMATCH";
  }
  return { id: v.id, expected: v.error ?? "canonical+sha256", result: actual === "MATCH" ? "PASS" : "FAIL" };
});

const two = validateSpecContract(loadBase("two-object"), { mode: "STANDARD" });
const one = validateSpecContract(loadBase("one-object"), { mode: "UNIT_SMOKE" });
const report = {
  stage: "B1",
  scope: "ExperienceSpec v0.2 structural contract and integer-only JCS; semantic evidence, rights and graph checks are B2",
  b1Codes: [...CONTRACT_CODES],
  summary: {
    validatorCases: validator.length,
    validatorPass: validator.filter((x) => x.result === "PASS").length,
    casesWithOnlyB1Codes: validator.filter((x) => x.expectedB1Codes.length > 0 && x.deferredToB2.length === 0).length,
    validCasesPendingB2: validator.filter((x) => x.oracleVerdict === "VALID").length,
    casesWithB2Codes: validator.filter((x) => x.deferredToB2.length > 0).length,
    jcsVectors: jcs.length,
    jcsPass: jcs.filter((x) => x.result === "PASS").length,
  },
  baseSpecHashes: { "two-object/STANDARD": two.specSha256, "one-object/UNIT_SMOKE": one.specSha256 },
  validator,
  jcs,
};
const text = JSON.stringify(report, null, 2) + "\n";
writeFileSync(join(ROOT, "reports", "evidence", "B1_CONTRACT_EVIDENCE.json"), text, "utf8");
console.log("B1 evidence", report.summary, "sha256", sha256Hex(text));
