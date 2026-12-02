// B5.1 adversarial integrity scenarios (shared by tests/b5_1 and tools/b5_1-evidence.ts). Synthetic fixtures only.
// Each scenario returns a JSON-serializable observation. No clock, randomness or local paths. No test() calls here.
// Scenarios were written before the B5.1 source change and run against B5 (b112c6a) first; see ADR-0006.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize, canonicalSha256, sha256Hex } from "../../src/contract/jcs.ts";
import { buildRecord, EVIDENCE_VERSION, integrate } from "../../src/integration/pipeline.ts";
import { MAX_STEPS, run, RUNTIME_VERSION } from "../../src/runtime/run.ts";
import type { RuntimeResult } from "../../src/runtime/run.ts";
import { validate, VALIDATOR_VERSION, validateText } from "../../src/validator/validate.ts";
import type { ValidationResult } from "../../src/validator/validate.ts";
import { applyPatch, loadBase, loadSnapshot, readJson, ROOT } from "./fixtures.ts";
import type { PatchOp } from "./fixtures.ts";
import { E2E_SCRIPT, EVIDENCE_PATH, evidenceText, rawSpec } from "./integration-scenarios.ts";

export type Defect = "B5-05" | "B5-06" | "B5-07";
export type Kind = "COUNTEREXAMPLE" | "POLICY" | "CONTROL";

export interface B51Scenario {
  id: string;
  defect: Defect;
  kind: Kind;
  title: string;
  /** What B5 (b112c6a) did with the same input, observed in the B5.1 pre-fix run. */
  preFix: string;
  observe: () => Record<string, unknown>;
  expect: Record<string, unknown>;
}

const START = { event: "user:start" };
const STD = { mode: "STANDARD" } as const;
const two = (ops: PatchOp[] = []): Record<string, unknown> => applyPatch(loadBase("two-object"), ops) as Record<string, unknown>;
const snap = (ops: PatchOp[] = []): Record<string, unknown> => applyPatch(loadSnapshot(), ops) as Record<string, unknown>;
const genuine = (): ValidationResult => validate(two(), snap(), STD);
const startScript = (n: number): unknown[] => Array.from({ length: n }, () => ({ ...START }));
const infoScript = (n: number): unknown[] => [{ ...START }, ...Array.from({ length: n - 1 }, () => ({ node: "n_info" }))];
const inStack = (fn: string): boolean => new RegExp(`\\bat ${fn} \\(`).test(new Error().stack ?? "");
const MARKUP = "<script>alert(1)</script>";
const FABRICATED = "The maker was J. Doe.";

/** Array proxy whose first `length` read reports `firstLength`; every other read is the real target. */
function lyingLength(target: unknown[], firstLength: number): unknown[] {
  let reads = 0;
  return new Proxy(target, {
    get(t, k, r) {
      if (k === "length" && reads++ === 0) return firstLength;
      return Reflect.get(t, k, r);
    },
  });
}

/** One-element array whose element is a getter: the first read returns `first`, later reads return `later`. */
function flippingScript(first: unknown, later: unknown): { script: unknown[]; reads: () => number } {
  let n = 0;
  const script: unknown[] = [];
  Object.defineProperty(script, 0, { enumerable: true, configurable: true, get: () => (n++ === 0 ? first : later) });
  return { script, reads: () => n };
}

/** Empty-array proxy that synthesizes actions: its first length read reports `firstLength`, later reads `laterLength`
 *  (B5.1 challenge finding F2). */
function synthesizedScript(firstLength: number, laterLength: number): { script: unknown[]; indexReads: () => number } {
  let lengthReads = 0;
  let indexReads = 0;
  const isIndex = (k: string | symbol): boolean => typeof k === "string" && /^\d+$/.test(k);
  const script = new Proxy([] as unknown[], {
    get(t, k, r) {
      if (k === "length") return lengthReads++ === 0 ? firstLength : laterLength;
      if (isIndex(k)) {
        indexReads++;
        return { ...START };
      }
      return Reflect.get(t, k, r);
    },
    getOwnPropertyDescriptor(t, k) {
      if (isIndex(k)) {
        indexReads++;
        return { value: { ...START }, writable: true, enumerable: true, configurable: true };
      }
      return Reflect.getOwnPropertyDescriptor(t, k);
    },
  });
  return { script, indexReads: () => indexReads };
}

const runBrief = (r: RuntimeResult): Record<string, unknown> => ({
  error: r.error,
  reason: typeof r.errorDetail?.reason === "string" ? r.errorDetail.reason : null,
  detailLength: typeof r.errorDetail?.length === "number" ? r.errorDetail.length : null,
  steps: r.steps.length,
  trace: r.stateTrace.length,
});

const locatorOn = (text: string): PatchOp[] =>
  [{ op: "replace", path: "/claims/0/locator", value: { field: "notes", start: 0, end: text.length, quoteSha256: sha256Hex(text) } }];

export const B51_SCENARIOS: B51Scenario[] = [
  // ----- B5-05: the 50-step bound must hold on the copy that is executed -----
  {
    id: "A01", defect: "B5-05", kind: "COUNTEREXAMPLE", title: "proxy script whose first length read says 1 but holds 200 actions",
    preFix: "error null, 200 steps executed",
    observe: () => runBrief(run(two(), snap(), lyingLength(startScript(200), 1), { ...STD, validation: genuine() })),
    expect: { error: "STEP_LIMIT", detailLength: 200, steps: 0, trace: 0 },
  },
  {
    id: "A02", defect: "B5-05", kind: "COUNTEREXAMPLE", title: "spec getter appends 120 actions to a 1-action script while B3 copies the spec",
    preFix: "error null, 121 steps executed",
    observe: () => {
      const script: unknown[] = [{ ...START }];
      const spec = two();
      const specId = spec.specId;
      let armed = true;
      Object.defineProperty(spec, "specId", {
        enumerable: true,
        get() {
          if (armed) {
            armed = false;
            for (let i = 0; i < 120; i++) script.push({ ...START });
          }
          return specId;
        },
      });
      const r = run(spec, snap(), script, { ...STD, validation: genuine() });
      return { ...runBrief(r), scriptLengthAfter: script.length, firstStepEvent: r.steps[0]?.event ?? null };
    },
    expect: { error: null, steps: 1, scriptLengthAfter: 121, firstStepEvent: "user:start" },
  },
  {
    id: "A03", defect: "B5-05", kind: "CONTROL", title: "plain 100,000-action script is refused before any validation work",
    preFix: "STEP_LIMIT, length 100000, 0 steps",
    observe: () => runBrief(run(two(), snap(), startScript(100_000), { ...STD, validation: genuine() })),
    expect: { error: "STEP_LIMIT", detailLength: 100000, steps: 0, trace: 0 },
  },
  {
    id: "A04", defect: "B5-05", kind: "COUNTEREXAMPLE", title: "proxy script whose first length read says 1 but holds 100,000 actions",
    preFix: "OUTPUT_LIMIT after 1,964 executed steps (partial trace returned)",
    observe: () => runBrief(run(two(), snap(), lyingLength(startScript(100_000), 1), { ...STD, validation: genuine() })),
    expect: { error: "STEP_LIMIT", detailLength: 100000, steps: 0, trace: 0 },
  },
  {
    id: "A05", defect: "B5-05", kind: "COUNTEREXAMPLE", title: "lying proxy at the boundary: 50 actions run, 51 actions are refused",
    preFix: "50: 50 steps; 51: error null, 51 steps executed",
    observe: () => {
      const v = genuine();
      return {
        fifty: runBrief(run(two(), snap(), lyingLength(infoScript(50), 1), { ...STD, validation: v })),
        fiftyOne: runBrief(run(two(), snap(), lyingLength(infoScript(51), 1), { ...STD, validation: v })),
        maxSteps: MAX_STEPS,
      };
    },
    expect: {
      fifty: { error: null, reason: null, detailLength: null, steps: 50, trace: 51 },
      fiftyOne: { error: "STEP_LIMIT", reason: null, detailLength: 51, steps: 0, trace: 0 },
      maxSteps: 50,
    },
  },
  {
    id: "A06", defect: "B5-05", kind: "CONTROL", title: "flip-on-read script element is read once and the first value is executed",
    preFix: "1 element read, user:start executed",
    observe: () => {
      const f = flippingScript({ ...START }, { node: "n_info" });
      const r = run(two(), snap(), f.script, { ...STD, validation: genuine() });
      return { ...runBrief(r), elementReads: f.reads(), firstStepEvent: r.steps[0]?.event ?? null };
    },
    expect: { error: null, steps: 1, elementReads: 1, firstStepEvent: "user:start" },
  },
  {
    id: "A07", defect: "B5-05", kind: "COUNTEREXAMPLE", title: "options.validation is read exactly once",
    preFix: "validation read twice",
    observe: () => {
      const v = genuine();
      let reads = 0;
      const options = { mode: "STANDARD" as const, get validation() { reads++; return v; } };
      const r = run(two(), snap(), E2E_SCRIPT, options);
      return { error: r.error, steps: r.steps.length, validationReads: reads };
    },
    expect: { error: null, steps: 5, validationReads: 1 },
  },
  {
    id: "A08", defect: "B5-05", kind: "COUNTEREXAMPLE", title: "proxy claiming 1,000,000 synthesized actions is refused without reading them",
    preFix: "OUTPUT_LIMIT after 1,964 executed steps; 1,000,000 element reads",
    observe: () => {
      const s = synthesizedScript(1, 1_000_000);
      return { ...runBrief(run(two(), snap(), s.script, { ...STD, validation: genuine() })), indexReads: s.indexReads() };
    },
    expect: { error: "SCRIPT_INVALID", reason: "NOT_CANONICAL", steps: 0, trace: 0, indexReads: 0 },
  },
  // ----- B5-06: a B2 report must describe exactly one input snapshot -----
  {
    id: "B01", defect: "B5-06", kind: "COUNTEREXAMPLE", title: "spec getter returns markup only while the spec is being hashed",
    preFix: "VALID with specSha256 of a document that B2 rejects (UNSAFE_TEXT)",
    observe: () => {
      const spec = two() as { claims: Record<string, unknown>[] };
      const benign = spec.claims[0].statement;
      Object.defineProperty(spec.claims[0], "statement", { enumerable: true, get: () => (inStack("encode") ? MARKUP : benign) });
      const r = validate(spec, snap(), STD);
      return { verdict: r.verdict, codes: r.codes, specSha256: r.specSha256, paths: r.issues.map((i) => i.path) };
    },
    expect: { verdict: "REJECTED", codes: ["SCHEMA_INVALID"], specSha256: null, paths: ["/claims/0/statement"] },
  },
  {
    id: "B02", defect: "B5-06", kind: "COUNTEREXAMPLE", title: "snapshot getter returns fabricated content only to the locator check",
    preFix: "VALID, sourceBound true, quote absent from the hashed snapshot",
    observe: () => {
      const s = snap() as { assets: Record<string, unknown>[] };
      const real = s.assets[0].content as Record<string, string>;
      Object.defineProperty(s.assets[0], "content", { enumerable: true, get: () => (inStack("locatorResolves") ? { ...real, notes: FABRICATED } : real) });
      const r = validate(two(locatorOn(FABRICATED)), s, STD);
      return { verdict: r.verdict, codes: r.codes, snapshotSha256: r.snapshotSha256, sourceBound: r.status.sourceBound, paths: r.issues.map((i) => i.path) };
    },
    expect: { verdict: "REJECTED", codes: ["SCHEMA_INVALID"], snapshotSha256: null, sourceBound: false, paths: ["#snapshot/assets/0/content"] },
  },
  {
    id: "B03", defect: "B5-06", kind: "COUNTEREXAMPLE", title: "proxy claim returns markup only while the spec is being hashed",
    preFix: "VALID with specSha256 of the markup document, not of the document judged",
    observe: () => {
      const spec = two() as { claims: unknown[] };
      spec.claims[0] = new Proxy(spec.claims[0] as object, {
        get: (t, k, r) => (k === "statement" && inStack("encode") ? MARKUP : Reflect.get(t, k, r)),
      });
      const r = validate(spec, snap(), STD);
      return { verdict: r.verdict, codes: r.codes, specHashIsJudgedDocument: r.specSha256 === canonicalSha256(two()) };
    },
    expect: { verdict: "VALID", codes: [], specHashIsJudgedDocument: true },
  },
  {
    id: "B04", defect: "B5-06", kind: "COUNTEREXAMPLE", title: "proxy asset reports UNKNOWN rights only while the snapshot is being hashed",
    preFix: "VALID, rightsCleared true, snapshotSha256 of a snapshot whose rights B2 blocks",
    observe: () => {
      const s = snap() as { assets: unknown[] };
      s.assets[1] = new Proxy(s.assets[1] as object, {
        get: (t, k, r) => (k === "license" && inStack("encode") ? "UNKNOWN" : Reflect.get(t, k, r)),
      });
      const r = validate(two(), s, STD);
      return { verdict: r.verdict, rightsCleared: r.status.rightsCleared, snapshotHashIsJudgedSnapshot: r.snapshotSha256 === canonicalSha256(snap()) };
    },
    expect: { verdict: "VALID", rightsCleared: true, snapshotHashIsJudgedSnapshot: true },
  },
  {
    id: "B05", defect: "B5-06", kind: "COUNTEREXAMPLE", title: "proxy record content returns a fabricated quote only to the locator check",
    preFix: "VALID, sourceBound true",
    observe: () => {
      const s = snap() as { assets: Record<string, unknown>[] };
      s.assets[0].content = new Proxy(s.assets[0].content as object, {
        get: (t, k, r) => (k === "notes" && inStack("locatorResolves") ? FABRICATED : Reflect.get(t, k, r)),
      });
      const r = validate(two(locatorOn(FABRICATED)), s, STD);
      return { verdict: r.verdict, codes: r.codes, sourceBound: r.status.sourceBound };
    },
    expect: { verdict: "NEEDS_MORE_EVIDENCE", codes: ["LOCATOR_QUOTE_MISMATCH"], sourceBound: false },
  },
  {
    id: "B06", defect: "B5-06", kind: "POLICY", title: "accessor properties are not JSON data and are refused, even when they look consistent",
    preFix: "VALID (the getter returned the same claim on every read)",
    observe: () => {
      const spec = two() as { claims: unknown[] };
      const c0 = spec.claims[0];
      Object.defineProperty(spec.claims, 0, { enumerable: true, configurable: true, get: () => c0 });
      const r = validate(spec, snap(), STD);
      return { verdict: r.verdict, codes: r.codes, specSha256: r.specSha256, paths: r.issues.map((i) => i.path) };
    },
    expect: { verdict: "REJECTED", codes: ["SCHEMA_INVALID"], specSha256: null, paths: ["/claims/0"] },
  },
  {
    id: "B07", defect: "B5-06", kind: "POLICY", title: "a proxy trap that throws yields a REJECTED report instead of an exception",
    preFix: "validate() threw Error: boom",
    observe: () => {
      try {
        const r = validate(new Proxy(two(), { ownKeys: () => { throw new Error("boom"); } }), snap(), STD);
        return { threw: false, verdict: r.verdict, codes: r.codes, paths: r.issues.map((i) => i.path) };
      } catch (e) {
        return { threw: true, message: e instanceof Error ? e.message : String(e) };
      }
    },
    expect: { threw: false, verdict: "REJECTED", codes: ["SCHEMA_INVALID"], paths: [""] },
  },
  {
    id: "B08", defect: "B5-06", kind: "CONTROL", title: "duplicate keys in spec text are still refused",
    preFix: "REJECTED DUPLICATE_KEY",
    observe: () => {
      const r = validateText('{"schemaVersion":"0.2","schemaVersion":"0.1"}', snap(), STD);
      return { verdict: r.verdict, codes: r.codes, reportSha256: r.reportSha256 };
    },
    expect: { verdict: "REJECTED", codes: ["DUPLICATE_KEY"], reportSha256: "088b6b00d9123b3334358c444f0f575a5e3744c04bad5a6e5c548b67bd47ce8d" },
  },
  {
    id: "B09", defect: "B5-06", kind: "CONTROL", title: "an own __proto__ key from JSON text is kept as a field (UNKNOWN_FIELD), not turned into a prototype",
    preFix: "REJECTED UNKNOWN_FIELD for text and parsed object alike",
    observe: () => {
      const text = rawSpec("two-object").replace("{", '{"__proto__":{"x":1},');
      const fromText = validateText(text, snap(), STD);
      const fromObject = validate(JSON.parse(text), snap(), STD);
      return { textCodes: fromText.codes, objectCodes: fromObject.codes, sameReport: fromText.reportSha256 === fromObject.reportSha256,
        reportSha256: fromObject.reportSha256 };
    },
    expect: { textCodes: ["UNKNOWN_FIELD"], objectCodes: ["UNKNOWN_FIELD"], sameReport: true,
      reportSha256: "468bdde0251f488734891fd8a2c62f04c64120928a5de6aa861b9dc01c90b944" },
  },
  {
    id: "B10", defect: "B5-06", kind: "CONTROL", title: "a linear self-reference is still cut at depth 32 with the same report",
    preFix: "REJECTED BOUND_EXCEEDED and UNKNOWN_FIELD",
    observe: () => {
      const spec = two();
      spec.self = spec;
      const r = validate(spec, snap(), STD);
      return { verdict: r.verdict, codes: r.codes, reportSha256: r.reportSha256 };
    },
    expect: { verdict: "REJECTED", codes: ["BOUND_EXCEEDED", "UNKNOWN_FIELD"],
      reportSha256: "922996dece259d0219190715934500cb13ed7d51aeb61c692bbc5d6b5dc49aea" },
  },
  {
    id: "B11", defect: "B5-06", kind: "CONTROL", title: "a 300,000-element array is refused",
    preFix: "REJECTED with BOUND_EXCEEDED",
    observe: () => {
      const spec = two();
      spec.claims = Array.from({ length: 300_000 }, () => 0);
      const r = validate(spec, snap(), STD);
      return { verdict: r.verdict, hasBoundExceeded: r.codes.includes("BOUND_EXCEEDED") };
    },
    expect: { verdict: "REJECTED", hasBoundExceeded: true },
  },
  {
    id: "B12", defect: "B5-06", kind: "POLICY", title: "an object with two self-references (exponential walk) is refused promptly",
    preFix: "not run: the B5 walk visits about 2^32 nodes on this input",
    observe: () => {
      const spec: Record<string, unknown> = {};
      spec.x = spec;
      spec.y = spec;
      const r = validate(spec, snap(), STD);
      return { verdict: r.verdict, codes: r.codes, paths: r.issues.map((i) => i.path) };
    },
    expect: { verdict: "REJECTED", codes: ["BOUND_EXCEEDED"], paths: [""] },
  },
  // ----- B5-07: the B4 record must hash the script that B3 executed -----
  {
    id: "C01", defect: "B5-07", kind: "COUNTEREXAMPLE", title: "flip-on-read script element through integrate(): record hashes the executed script",
    preFix: "user:start executed, but inputs.scriptSha256 hashed [{node:n_info}] from a second read",
    observe: () => {
      const f = flippingScript({ ...START }, { node: "n_info" });
      const rec = integrate("b5.1-C01", rawSpec("two-object"), snap(), f.script, STD);
      return { stateTrace: rec.runtime.stateTrace, stepCount: rec.runtime.stepCount, elementReads: f.reads(),
        scriptHashIsExecutedScript: rec.inputs.scriptSha256 === canonicalSha256([START]) };
    },
    expect: { stateTrace: ["intro", "explore"], stepCount: 1, elementReads: 1, scriptHashIsExecutedScript: true },
  },
  {
    id: "C02", defect: "B5-07", kind: "COUNTEREXAMPLE", title: "snapshot proxy trap grows the caller's script during validation",
    preFix: "STEP_LIMIT on the grown 121-action script; record hashed the grown script",
    observe: () => {
      const script: unknown[] = [{ ...START }];
      let pushed = false;
      const hostile = new Proxy(snap(), {
        ownKeys(t) {
          if (!pushed) {
            pushed = true;
            for (let i = 0; i < 120; i++) script.push({ ...START });
          }
          return Reflect.ownKeys(t);
        },
      });
      const rec = integrate("b5.1-C02", rawSpec("two-object"), hostile, script, STD);
      return { error: rec.runtime.error, stepCount: rec.runtime.stepCount, scriptLengthAfter: script.length,
        scriptHashIsExecutedScript: rec.inputs.scriptSha256 === canonicalSha256([START]) };
    },
    expect: { error: null, stepCount: 1, scriptLengthAfter: 121, scriptHashIsExecutedScript: true },
  },
  {
    id: "C03", defect: "B5-07", kind: "COUNTEREXAMPLE", title: "supplied report hashes must be 64 lowercase hex characters",
    preFix: "arbitrary strings such as 'APPROVED BY CURATOR - publish now' were copied into the record",
    observe: () => {
      const spec = two();
      const s = snap();
      const v = validate(spec, s, STD);
      const runtime = run(spec, s, E2E_SCRIPT, { ...STD, validation: v });
      const shape = (claimed: unknown): unknown =>
        buildRecord("b5.1-C03", "STANDARD", null, E2E_SCRIPT, v, runtime, { ...v, reportSha256: claimed }).runtime.suppliedReportSha256;
      return {
        approvedText: shape("APPROVED BY CURATOR - publish now"), hex63: shape("a".repeat(63)), hex65: shape("a".repeat(65)),
        upperHex: shape("A".repeat(64)), nonHex: shape("g".repeat(64)), number: shape(12345),
        lowerHexKept: shape("b".repeat(64)) === "b".repeat(64),
        genuineKept: buildRecord("b5.1-C03", "STANDARD", null, E2E_SCRIPT, v, runtime).runtime.suppliedReportSha256 === v.reportSha256,
      };
    },
    expect: { approvedText: null, hex63: null, hex65: null, upperHex: null, nonHex: null, number: null, lowerHexKept: true, genuineKept: true },
  },
  {
    id: "C04", defect: "B5-07", kind: "CONTROL", title: "a well-formed but wrong report hash is kept as supplied and never matches B3's fresh report",
    preFix: "VALIDATION_MISMATCH; supplied hash recorded",
    observe: () => {
      const spec = two();
      const s = snap();
      const v = validate(spec, s, STD);
      const forged = { ...v, reportSha256: "c".repeat(64) };
      const rec = buildRecord("b5.1-C04", "STANDARD", null, E2E_SCRIPT, v, run(spec, s, E2E_SCRIPT, { ...STD, validation: forged }), forged);
      return { error: rec.runtime.error, reason: rec.runtime.reason, supplied: rec.runtime.suppliedReportSha256,
        suppliedMatchesFresh: rec.runtime.suppliedReportSha256 === rec.runtime.validationReportSha256 };
    },
    expect: { error: "RUNTIME_REFUSED_UNVALIDATED", reason: "VALIDATION_MISMATCH", supplied: "c".repeat(64), suppliedMatchesFresh: false },
  },
  {
    id: "C05", defect: "B5-07", kind: "CONTROL", title: "legitimate plain inputs reproduce the committed B4 record for F2-01 byte for byte",
    preFix: "identical",
    observe: () => {
      const b4 = readJson(EVIDENCE_PATH) as { entries: { id: string; record: unknown }[] };
      const committed = b4.entries.find((e) => e.id === "F2-01")?.record;
      return { identical: canonicalize(integrate("F2-01", rawSpec("two-object"), snap(), E2E_SCRIPT, STD)) === canonicalize(committed) };
    },
    expect: { identical: true },
  },
  {
    id: "C06", defect: "B5-07", kind: "COUNTEREXAMPLE", title: "integrate() reads a lying script proxy once; B3 runs exactly that copy and the record hashes it",
    preFix: "OUTPUT_LIMIT after 1,964 executed steps; 2,000,000 element reads; record hashed a 1,000,000-action script",
    observe: () => {
      const s = synthesizedScript(1, 1_000_000);
      const rec = integrate("b5.1-C06", rawSpec("two-object"), snap(), s.script, STD);
      return { executed: rec.runtime.executed, error: rec.runtime.error, stepCount: rec.runtime.stepCount,
        scriptHashIsExecutedScript: rec.inputs.scriptSha256 === canonicalSha256([START]), indexReads: s.indexReads() };
    },
    expect: { executed: true, error: null, stepCount: 1, scriptHashIsExecutedScript: true, indexReads: 1 },
  },
  {
    id: "C07", defect: "B5-07", kind: "COUNTEREXAMPLE", title: "integrate() with a script too large to copy records no script hash and runs nothing",
    preFix: "STEP_LIMIT, but the record hashed a never-executed 1,000,000-action script after 1,000,000 element reads",
    observe: () => {
      const s = synthesizedScript(1_000_000, 1_000_000);
      const rec = integrate("b5.1-C07", rawSpec("two-object"), snap(), s.script, STD);
      return { scriptSha256: rec.inputs.scriptSha256, executed: rec.runtime.executed, error: rec.runtime.error, indexReads: s.indexReads() };
    },
    expect: { scriptSha256: null, executed: false, error: "STEP_LIMIT", indexReads: 0 },
  },
];

/** Compare an observation with the scenario expectation; returns mismatches (empty when it matches). */
export function checkB51(s: B51Scenario, observed: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(s.expect)) {
    if (JSON.stringify(observed[k]) !== JSON.stringify(v)) out.push(`${k}: expected ${JSON.stringify(v)} got ${JSON.stringify(observed[k])}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Deterministic B5.1 evidence (reports/evidence/B5_1_INTEGRITY_EVIDENCE.json). No clock, paths or environment.

export const B5_1_EVIDENCE_VERSION = "b5.1-1";
export const B5_1_EVIDENCE_PATH = "reports/evidence/B5_1_INTEGRITY_EVIDENCE.json";
export const B5_1_PARENT_COMMIT = "b112c6a93c715e027a8ad3155f35a667f5260396";
const B4_COMMITTED_SHA256 = "3bcb03e5616cc8ad426389b25cd977881c43e46f3dc54537de8f7ffcd928fba3";

export function b51EvidenceReport() {
  const entries = B51_SCENARIOS.map((s) => {
    const observed = s.observe();
    const mismatches = checkB51(s, observed);
    return { id: s.id, defect: s.defect, kind: s.kind, title: s.title, preFix: s.preFix, expect: s.expect, observed,
      result: mismatches.length === 0 ? "PASS" : "FAIL", mismatches };
  });
  const committed = readFileSync(join(ROOT, EVIDENCE_PATH));
  const regenerated = evidenceText();
  const count = (f: (e: (typeof entries)[number]) => boolean): number => entries.filter(f).length;
  return {
    stage: "B5.1",
    evidenceVersion: B5_1_EVIDENCE_VERSION,
    parentCommit: B5_1_PARENT_COMMIT,
    scope: "Integrity patch for B5-05, B5-06 and B5-07 only. No output-policy, UNSAFE_TEXT, object-count or OAP change.",
    determinism: "No wall clock, local paths or environment data in this file. Test-run metadata is kept outside this digest.",
    formatVersions: { validatorVersion: VALIDATOR_VERSION, runtimeVersion: RUNTIME_VERSION, b4RecordVersion: EVIDENCE_VERSION,
      note: "Unchanged on purpose: outputs for every canonical JSON input are byte-identical to B5 (see b4Baseline and ADR-0006)." },
    b4Baseline: {
      file: EVIDENCE_PATH,
      recordedSha256: B4_COMMITTED_SHA256,
      committedSha256: sha256Hex(committed.toString("utf8")),
      regeneratedSha256: sha256Hex(regenerated),
      identical: committed.toString("utf8") === regenerated,
      differences: committed.toString("utf8") === regenerated ? [] : ["B4 evidence no longer regenerates byte-identically"],
    },
    summary: {
      scenarios: entries.length,
      pass: count((e) => e.result === "PASS"),
      byDefect: { "B5-05": count((e) => e.defect === "B5-05"), "B5-06": count((e) => e.defect === "B5-06"), "B5-07": count((e) => e.defect === "B5-07") },
      byKind: { COUNTEREXAMPLE: count((e) => e.kind === "COUNTEREXAMPLE"), POLICY: count((e) => e.kind === "POLICY"), CONTROL: count((e) => e.kind === "CONTROL") },
    },
    residualRisks: [
      "An in-process Proxy can still run code inside its traps while it is copied (for example, build a large ownKeys list before the size bound is checked); only the copy is trusted afterwards.",
      "B1 validateSpecContract and validateSnapshotContract still read their argument more than once; use B2 validate() or validateText() for a binding verdict.",
      "A well-formed SHA-256 string is a shape check, not authenticity; B3 still compares the full supplied report with its fresh one.",
      "Copies are bounded at 262,144 values; anything larger fails closed (B3: NOT_CANONICAL, INPUT_NOT_CANONICAL or VALIDATION_MISMATCH).",
      "B5-01, B5-02 and B5-11 (P1) are untouched: visitor-facing output, real museum data and publishing stay blocked.",
    ],
    entries,
  };
}

/** Exact bytes of the B5.1 evidence file. */
export const b51EvidenceText = (): string => JSON.stringify(b51EvidenceReport(), null, 2) + "\n";
