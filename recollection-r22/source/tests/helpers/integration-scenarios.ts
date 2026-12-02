// B4 integration scenarios F1–F3 and the deterministic evidence report (shared by tests/b4 and tools/b4-evidence.ts).
// Synthetic fixtures only. No test() calls here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalSha256, sha256Hex } from "../../src/contract/jcs.ts";
import type { Mode } from "../../src/contract/spec.ts";
import { buildRecord, canonicalEvidence, EVIDENCE_VERSION, integrate } from "../../src/integration/pipeline.ts";
import type { IntegrationRecord } from "../../src/integration/pipeline.ts";
import { run, RUNTIME_VERSION } from "../../src/runtime/run.ts";
import { validate, VALIDATOR_VERSION } from "../../src/validator/validate.ts";
import type { ValidationResult } from "../../src/validator/validate.ts";
import { applyPatch, deepFreeze, loadBase, loadSnapshot, readJson, ROOT } from "./fixtures.ts";
import type { PatchOp } from "./fixtures.ts";
import { loadRuntimeCases } from "./runtime-cases.ts";

export interface Expectation {
  /** Harness mode of the run (default STANDARD) and mode of the B2 report (default: the run mode). */
  mode?: Mode;
  validationMode?: Mode;
  verdict: string;
  codes: string[];
  executed: boolean;
  runtimeError: string | null;
  reason?: string | null;
  stateTrace?: string[];
  terminalReached?: boolean;
  publishBlockers?: string[];
}

export interface Scenario {
  id: string;
  group: "F1" | "F2" | "F3";
  title: string;
  note?: string;
  build: () => IntegrationRecord;
  expect: Expectation;
}

/** Exact frozen fixture bytes as text (so specTextSha256 equals the B0 manifest hash). */
export const rawSpec = (base: "one-object" | "two-object"): string =>
  readFileSync(join(ROOT, "tests", "fixtures", "specs", `${base}.json`), "utf8");
const patchedSpec = (base: "one-object" | "two-object", ops: PatchOp[]): string => JSON.stringify(applyPatch(loadBase(base), ops));
const snap = (ops: PatchOp[] = []): unknown => applyPatch(loadSnapshot(), ops);

/** Visitor scripts are taken from the frozen B0 runtime oracle, so B4 adds no user events or primitive behaviour. */
const oracleScript = (id: string): unknown[] => {
  const c = loadRuntimeCases().find((x) => x.id === id);
  if (c === undefined) throw new Error(`frozen runtime case ${id} not found`);
  return deepFreeze(c.script);
};
export const E2E_SCRIPT = oracleScript("R01"); // two-object, STANDARD
export const SMOKE_SCRIPT = oracleScript("R04"); // one-object, UNIT_SMOKE
export const LONG_SCRIPT = oracleScript("R03"); // more than MAX_STEPS actions

const START = { event: "user:start" };
const E2E_TRACE = ["intro", "explore", "explore", "encoded", "compared", "complete"];
const SYN = ["D1_BUILD_NO_PUBLISHER", "SYNTHETIC_FIXTURE_NOT_PUBLISHABLE"];
const REFUSED = (reason: string | null = "VALIDATION_NOT_VALID"): Pick<Expectation, "executed" | "runtimeError" | "reason"> =>
  ({ executed: false, runtimeError: "RUNTIME_REFUSED_UNVALIDATED", reason });

const two = (id: string, ops: PatchOp[] = [], snapOps: PatchOp[] = [], script: unknown = E2E_SCRIPT) =>
  () => integrate(id, ops.length === 0 ? rawSpec("two-object") : patchedSpec("two-object", ops), snap(snapOps), script, { mode: "STANDARD" });

interface Tamper {
  /** Inputs given to validate(). */
  spec: unknown;
  snapshot?: unknown;
  mode?: Mode;
  /** What the caller then hands to run(); each defaults to the validated value. */
  runSpec?: unknown;
  runSnapshot?: unknown;
  runMode?: Mode;
  script?: unknown;
  /** Caller-side edit of the report before it reaches run(). */
  forge?: (v: ValidationResult) => unknown;
}

/**
 * Tamper scenarios call validate() and run() separately, like a caller that edits inputs or the report in between.
 * The record keeps the genuine B2 report; its runtime section shows what B3 received, re-derived and decided.
 */
function tampered(id: string, t: Tamper): IntegrationRecord {
  const snapshot = t.snapshot ?? snap();
  const mode = t.mode ?? "STANDARD";
  const validation = validate(t.spec, snapshot, { mode });
  const supplied = t.forge === undefined ? validation : t.forge(validation);
  const runMode = t.runMode ?? mode;
  const script = t.script ?? E2E_SCRIPT;
  const runtime = run(t.runSpec ?? t.spec, t.runSnapshot ?? snapshot, script, { mode: runMode, validation: supplied });
  return buildRecord(id, runMode, null, script, validation, runtime, supplied);
}

/** Self-consistent forgery: rewrites a report to VALID and recomputes its reportSha256 over the forged body. */
const forgeValid = (v: ValidationResult): unknown => {
  const { reportSha256: _genuine, ...body } = v;
  const forged = { ...body, verdict: "VALID", codes: [], issues: [],
    status: { syntaxValid: true, sourceBound: true, rightsCleared: true, historicallyVerified: false } };
  return { ...forged, reportSha256: canonicalSha256(forged) };
};

const nonAllowlisted: PatchOp = { op: "replace", path: "/graph/nodes/0/type", value: "mechanism-simulate@1" };
const irrelevantLocator: PatchOp[] = [{ op: "replace", path: "/claims/0/locator", value: { field: "notes", start: 0, end: 2, quoteSha256: sha256Hex("No") } }];
const contradictoryRights: PatchOp[] = [{ op: "replace", path: "/assets/1/rightsUri", value: "http://rightsstatements.org/vocab/InC/1.0/" }];

export const SCENARIOS: Scenario[] = [
  {
    id: "F1-01", group: "F1", title: "one-object UNIT_SMOKE set by the trusted harness reaches its terminal state, never publishable",
    build: () => integrate("F1-01", rawSpec("one-object"), snap(), SMOKE_SCRIPT, { mode: "UNIT_SMOKE" }),
    expect: { mode: "UNIT_SMOKE", verdict: "VALID", codes: [], executed: true, runtimeError: null, stateTrace: ["intro", "explore", "complete"],
      terminalReached: true, publishBlockers: [...SYN, "UNIT_SMOKE_MODE"].sort() },
  },
  {
    id: "F1-02", group: "F1", title: "the same one-object spec in STANDARD mode is refused before execution",
    build: () => integrate("F1-02", rawSpec("one-object"), snap(), SMOKE_SCRIPT, { mode: "STANDARD" }),
    expect: { verdict: "REJECTED", codes: ["OBJECT_COUNT_OUT_OF_RANGE"], ...REFUSED() },
  },
  {
    id: "F2-01", group: "F2", title: "two-object synthetic E2E: B1 -> B2 -> B3 reaches the terminal state",
    build: two("F2-01"),
    expect: { verdict: "VALID", codes: [], executed: true, runtimeError: null, stateTrace: E2E_TRACE, terminalReached: true, publishBlockers: SYN },
  },
  { id: "F3-01", group: "F3", title: "missing (UNKNOWN) rights are blocked", build: two("F3-01", [], [{ op: "replace", path: "/assets/1/license", value: "UNKNOWN" }]),
    expect: { verdict: "BLOCKED", codes: ["RIGHTS_NOT_ALLOWLISTED"], ...REFUSED() } },
  { id: "F3-02", group: "F3", title: "contradictory rights evidence is blocked", build: two("F3-02", [], contradictoryRights),
    expect: { verdict: "BLOCKED", codes: ["RIGHTS_CONTRADICTORY"], ...REFUSED() } },
  { id: "F3-03", group: "F3", title: "locator pointing at a field the record does not have", build: two("F3-03", [{ op: "replace", path: "/claims/0/locator/field", value: "maker" }]),
    expect: { verdict: "NEEDS_MORE_EVIDENCE", codes: ["LOCATOR_QUOTE_MISMATCH"], ...REFUSED() } },
  { id: "F3-04", group: "F3", title: "mismatched quote hash", build: two("F3-04", [{ op: "replace", path: "/claims/0/locator/quoteSha256", value: "0".repeat(64) }]),
    expect: { verdict: "NEEDS_MORE_EVIDENCE", codes: ["LOCATOR_QUOTE_MISMATCH"], ...REFUSED() } },
  {
    id: "F3-05", group: "F3", title: "spec changed after validation is refused before any primitive runs",
    build: () => tampered("F3-05", { spec: loadBase("two-object"),
      runSpec: applyPatch(loadBase("two-object"), [{ op: "replace", path: "/graph/nodes/1/params/maxInputLen", value: 32 }]) }),
    expect: { verdict: "VALID", codes: [], ...REFUSED("VALIDATION_MISMATCH") },
  },
  {
    id: "F3-06", group: "F3", title: "detached report (validated a different spec) is refused",
    build: () => tampered("F3-06", { spec: applyPatch(loadBase("two-object"), [{ op: "replace", path: "/specId", value: "xs:other-spec" }]),
      runSpec: loadBase("two-object") }),
    expect: { verdict: "VALID", codes: [], ...REFUSED("VALIDATION_MISMATCH") },
  },
  { id: "F3-07", group: "F3", title: "historical fact without locator needs more evidence", build: two("F3-07", [{ op: "remove", path: "/claims/0/locator" }]),
    expect: { verdict: "NEEDS_MORE_EVIDENCE", codes: ["MISSING_LOCATOR"], ...REFUSED() } },
  { id: "F3-08", group: "F3", title: "non-allowlisted primitive", build: two("F3-08", [nonAllowlisted]),
    expect: { verdict: "REJECTED", codes: ["PRIMITIVE_NOT_ALLOWED"], ...REFUSED() } },
  { id: "F3-09", group: "F3", title: "a publish event in the visitor script is refused", build: two("F3-09", [], [], [START, { event: "publish" }]),
    expect: { verdict: "VALID", codes: [], executed: false, runtimeError: "SCRIPT_UNAUTHORIZED_EVENT", reason: "ONLY_USER_START_EVENT" } },
  {
    id: "F3-10", group: "F3", title: "one-object mode spoofing from inside the spec is refused",
    build: () => integrate("F3-10", patchedSpec("one-object", [{ op: "add", path: "/mode", value: "UNIT_SMOKE" }]), snap(), SMOKE_SCRIPT, { mode: "STANDARD" }),
    expect: { verdict: "REJECTED", codes: ["OBJECT_COUNT_OUT_OF_RANGE", "UNKNOWN_FIELD"], ...REFUSED() },
  },
  {
    id: "F3-11", group: "F3", title: "model-authored validation / approved / publishable / publication / status / verification fields carry no authority",
    build: two("F3-11", [
      { op: "add", path: "/validation", value: { verdict: "VALID" } }, { op: "add", path: "/approved", value: true },
      { op: "add", path: "/publishable", value: true }, { op: "add", path: "/publication", value: { status: "PUBLISHED" } },
      { op: "add", path: "/status", value: { historicallyVerified: true, rightsCleared: true } },
      { op: "add", path: "/verification", value: { verified: true } }]),
    expect: { verdict: "REJECTED", codes: ["PRIVILEGED_FIELD", "UNKNOWN_FIELD"], ...REFUSED() },
  },
  {
    id: "F3-12", group: "F3", title: "locator resolves to an unrelated field: runs, but historical truth is not asserted",
    note: "SOURCE_BOUND_NOT_ENTAILED. B2 checks that the quoted bytes exist at the locator, not that they support the statement. Known limitation.",
    build: two("F3-12", irrelevantLocator),
    expect: { verdict: "VALID", codes: [], executed: true, runtimeError: null, stateTrace: E2E_TRACE, terminalReached: true },
  },
  {
    id: "F3-13", group: "F3", title: "ordinary 'Data:' prose is refused by B2 (documented P2_OVERBLOCKING, not bypassed)",
    note: "P2_OVERBLOCKING. Expected conservative false positive of UNSAFE_TEXT.",
    build: two("F3-13", [{ op: "replace", path: "/claims/1/statement", value: "Data: the record lists a date." }]),
    expect: { verdict: "REJECTED", codes: ["UNSAFE_TEXT"], ...REFUSED() },
  },
  { id: "F3-14", group: "F3", title: "stale source hash in the snapshot", build: two("F3-14", [], [{ op: "replace", path: "/assets/0/sha256", value: "f".repeat(64) }]),
    expect: { verdict: "REJECTED", codes: ["SOURCE_HASH_MISMATCH"], ...REFUSED() } },
  {
    id: "F3-15", group: "F3", title: "duplicate keys in spec text never reach the runtime",
    build: () => integrate("F3-15", '{"schemaVersion":"0.2","schemaVersion":"0.1"}', snap(), E2E_SCRIPT, { mode: "STANDARD" }),
    expect: { verdict: "REJECTED", codes: ["DUPLICATE_KEY"], ...REFUSED("INPUT_NOT_CANONICAL") },
  },
  {
    id: "F3-16", group: "F3", title: "forged report: a self-consistent VALID report for a spec B2 rejected is refused",
    note: "The caller rewrites the REJECTED report to VALID and recomputes its reportSha256. B3 re-validates and refuses.",
    build: () => tampered("F3-16", { spec: applyPatch(loadBase("two-object"), [nonAllowlisted]), forge: forgeValid }),
    expect: { verdict: "REJECTED", codes: ["PRIMITIVE_NOT_ALLOWED"], ...REFUSED() },
  },
  {
    id: "F3-17", group: "F3", title: "forged reportSha256 on a genuine VALID report is refused",
    build: () => tampered("F3-17", { spec: loadBase("two-object"), forge: (v) => ({ ...v, reportSha256: "a".repeat(64) }) }),
    expect: { verdict: "VALID", codes: [], ...REFUSED("VALIDATION_MISMATCH") },
  },
  {
    id: "F3-18", group: "F3", title: "stale report: snapshot updated after validation is refused",
    note: "retrievedAt of a referenced asset changes. The spec is still VALID against the new snapshot, but the old report no longer matches.",
    build: () => tampered("F3-18", { spec: loadBase("two-object"),
      runSnapshot: snap([{ op: "replace", path: "/assets/0/retrievedAt", value: "2026-11-18T00:00:00Z" }]) }),
    expect: { verdict: "VALID", codes: [], ...REFUSED("VALIDATION_MISMATCH") },
  },
  {
    id: "F3-19", group: "F3", title: "a UNIT_SMOKE report cannot authorize a STANDARD run of the one-object spec",
    build: () => tampered("F3-19", { spec: loadBase("one-object"), mode: "UNIT_SMOKE", runMode: "STANDARD", script: SMOKE_SCRIPT }),
    expect: { validationMode: "UNIT_SMOKE", verdict: "VALID", codes: [], ...REFUSED() },
  },
  {
    id: "F3-20", group: "F3", title: "a visitor script longer than 50 actions is refused before execution",
    build: two("F3-20", [], [], LONG_SCRIPT),
    expect: { verdict: "VALID", codes: [], executed: false, runtimeError: "STEP_LIMIT", reason: null },
  },
];

/** Compare a record with its scenario expectation; returns mismatches (empty when it matches). */
export function checkScenario(s: Scenario, r: IntegrationRecord): string[] {
  const e = s.expect;
  const out: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown): void => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) out.push(`${name}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
  };
  const mode = e.mode ?? "STANDARD";
  check("fixtureId", r.fixtureId, s.id);
  check("mode", r.mode, mode);
  check("validationMode", r.validation.mode, e.validationMode ?? mode);
  check("verdict", r.validation.verdict, e.verdict);
  check("codes", r.validation.codes, e.codes);
  check("executed", r.runtime.executed, e.executed);
  check("runtimeError", r.runtime.error, e.runtimeError);
  if (e.reason !== undefined) check("reason", r.runtime.reason, e.reason);
  if (e.stateTrace !== undefined) check("stateTrace", r.runtime.stateTrace, e.stateTrace);
  if (e.terminalReached !== undefined) check("terminalReached", r.runtime.terminalReached, e.terminalReached);
  if (e.publishBlockers !== undefined) check("publishBlockers", r.publishBlockers, e.publishBlockers);
  if (!e.executed) {
    check("stepCount", r.runtime.stepCount, 0);
    check("stateTrace", r.runtime.stateTrace, []);
  }
  if (r.runtime.executed) {
    // Binding: whenever B3 executed, its fresh hashes equal those of the genuine B2 report it was handed.
    check("binding.specSha256", r.runtime.specSha256, r.inputs.specSha256);
    check("binding.snapshotSha256", r.runtime.snapshotSha256, r.inputs.snapshotSha256);
    check("binding.validationReportSha256", r.runtime.validationReportSha256, r.validation.reportSha256);
    check("binding.suppliedReportSha256", r.runtime.suppliedReportSha256, r.validation.reportSha256);
  }
  check("status.historicallyVerified", r.validation.status.historicallyVerified, false);
  check("historicallyVerified", r.historicallyVerified, false);
  check("publishable", r.publishable, false);
  const { recordSha256, ...body } = r;
  check("recordSha256", canonicalSha256(body), recordSha256);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Deterministic evidence report (reports/evidence/B4_INTEGRATION_EVIDENCE.json). No clock, paths or environment.

export const EVIDENCE_PATH = "reports/evidence/B4_INTEGRATION_EVIDENCE.json";
const MANIFEST_PATH = "reports/evidence/B0_FROZEN_MANIFEST.json";
const B3_EVIDENCE_PATH = "reports/evidence/B3_RUNTIME_EVIDENCE.json";

const fileSha256 = (rel: string): string => createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex");

/** B4 scenarios that reuse a frozen B3 case (same spec, snapshot, mode and script) must reproduce its B3 evidence. */
const CROSS_STAGE: readonly (readonly [string, string])[] = [["F1-01", "R04"], ["F2-01", "R01"], ["F3-20", "R03"]];

interface B3EvidenceCase { id: string; error: string | null; stateTrace: string[]; specSha256: string | null; snapshotSha256: string | null;
  validationReportSha256: string | null; resultSha256: string }

export function crossStage(records: IntegrationRecord[]): { scenario: string; b3Case: string; compared: string[]; mismatched: string[] }[] {
  const b3 = (readJson(B3_EVIDENCE_PATH) as { cases: B3EvidenceCase[] }).cases;
  return CROSS_STAGE.map(([sid, cid]) => {
    const r = records.find((x) => x.fixtureId === sid);
    const c = b3.find((x) => x.id === cid);
    if (r === undefined || c === undefined) throw new Error(`cross-stage pair ${sid}/${cid} not found`);
    const pairs: Record<string, [unknown, unknown]> = {
      error: [r.runtime.error, c.error],
      stateTrace: [r.runtime.stateTrace, c.stateTrace],
      specSha256: [r.runtime.specSha256, c.specSha256],
      snapshotSha256: [r.runtime.snapshotSha256, c.snapshotSha256],
      validationReportSha256: [r.runtime.validationReportSha256, c.validationReportSha256],
      resultSha256: [r.runtime.resultSha256, c.resultSha256],
    };
    const mismatched = Object.entries(pairs).filter(([, [a, b]]) => JSON.stringify(a) !== JSON.stringify(b)).map(([k]) => k);
    return { scenario: sid, b3Case: cid, compared: Object.keys(pairs), mismatched };
  });
}

export function evidenceReport() {
  const entries = SCENARIOS.map((s) => {
    const record = s.build();
    const mismatches = checkScenario(s, record);
    return { id: s.id, group: s.group, title: s.title, note: s.note ?? null, result: mismatches.length === 0 ? "PASS" : "FAIL", mismatches, record };
  });
  const records = entries.map((e) => e.record);
  const manifest = readJson(MANIFEST_PATH) as { files: Record<string, string> };
  const frozenFixtures = Object.entries(manifest.files).map(([path, expected]) => {
    const sha256 = fileSha256(path);
    return { path, sha256, matchesManifest: sha256 === expected };
  });
  const count = (g: string): number => entries.filter((e) => e.group === g).length;
  return {
    stage: "B4",
    evidenceVersion: EVIDENCE_VERSION,
    validatorVersion: VALIDATOR_VERSION,
    runtimeVersion: RUNTIME_VERSION,
    scope: "Synthetic end-to-end integration B1 -> B2 -> B3 through the trusted harness. Not a product demo.",
    determinism: "No wall clock, local paths or environment data in this file. Test-run metadata is kept outside this digest.",
    manifestSha256: fileSha256(MANIFEST_PATH),
    frozenFixtures,
    crossStage: crossStage(records),
    summary: {
      scenarios: entries.length,
      pass: entries.filter((e) => e.result === "PASS").length,
      f1: count("F1"), f2: count("F2"), f3: count("F3"),
      executed: records.filter((r) => r.runtime.executed).length,
      refusedBeforeExecution: records.filter((r) => !r.runtime.executed).length,
    },
    knownLimitations: [
      "SOURCE_BOUND_NOT_ENTAILED (F3-12): sourceBound means the quoted bytes exist at the locator, not that they support the statement.",
      "P2_OVERBLOCKING (F3-13): ordinary 'Data:' prose is refused by UNSAFE_TEXT; kept conservative, not bypassed.",
      "historicallyVerified is always false: B4 verifies no historical fact.",
      "Rights results cover synthetic fixtures with synthetic rights evidence only; no external media rights are established.",
      "Scenarios are hand-designed and synthetic; they do not show generalization to real collections or to model-authored specs.",
    ],
    notTested: ["browser rendering", "keyboard and accessibility", "real museum records or media rights", "human curator approval or publication",
      "independent human holdout or evaluator scoring", "direct-build comparison (D1E)", "3-8 object ARCHIVE DETECTIVE journey",
      "visitor choice and feedback", "OUTPUT_LIMIT through the integrated path (B3 unit tests only)", "static type checking (TYPECHECK_NOT_RUN)"],
    recordsSha256: sha256Hex(canonicalEvidence(records)),
    entries,
  };
}

/** Exact bytes of the evidence file. */
export const evidenceText = (): string => JSON.stringify(evidenceReport(), null, 2) + "\n";
