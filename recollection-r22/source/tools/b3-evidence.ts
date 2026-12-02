// Writes reports/evidence/B3_RUNTIME_EVIDENCE.json: per-case results for the frozen runtime cases R01–R06.
// Deterministic: no timestamps, no environment data. Run: node tools/b3-evidence.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../src/contract/jcs.ts";
import { MAX_STEPS, MAX_STEPS_BYTES, RUNTIME_VERSION } from "../src/runtime/run.ts";
import { ROOT } from "../tests/helpers/fixtures.ts";
import { compareCase, executeCase, loadRuntimeCases } from "../tests/helpers/runtime-cases.ts";

const cases = loadRuntimeCases().map((c) => {
  const r = executeCase(c);
  const mismatches = compareCase(c, r);
  return {
    id: c.id, mode: c.mode, scriptLength: c.script.length,
    error: r.error, stateTrace: r.stateTrace, terminalReached: r.terminalReached, firstErrorStep: r.firstErrorStep,
    specSha256: r.specSha256, snapshotSha256: r.snapshotSha256, validationReportSha256: r.validationReportSha256,
    resultSha256: r.resultSha256, mismatches, result: mismatches.length === 0 ? "PASS" : "FAIL",
  };
});
const report = {
  stage: "B3",
  runtimeVersion: RUNTIME_VERSION,
  scope: "Restricted runtime: re-validates via B1/B2, four primitives, declarative script, structured data only.",
  limits: { maxSteps: MAX_STEPS, maxStepsBytes: MAX_STEPS_BYTES, historicallyVerified: false, publishable: false, typecheck: "TYPECHECK_NOT_RUN" },
  summary: { cases: cases.length, pass: cases.filter((x) => x.result === "PASS").length },
  cases,
};
const text = JSON.stringify(report, null, 2) + "\n";
writeFileSync(join(ROOT, "reports", "evidence", "B3_RUNTIME_EVIDENCE.json"), text, "utf8");
console.log("B3 evidence", report.summary, "sha256", sha256Hex(text));
