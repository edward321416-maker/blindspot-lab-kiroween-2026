// B5.2 supplementary tests (ADR-0007), outside the 32 registered cases: binding after mutation, getters and proxies,
// unsupported primitive, SHA swap, bounds, determinism, the genuine B1->B4 route and the two-record DEMO_SIMULATION.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize } from "../../src/contract/jcs.ts";
import { integrate } from "../../src/integration/pipeline.ts";
import { run } from "../../src/runtime/run.ts";
import { validate } from "../../src/validator/validate.ts";
import { adaptVisitorOutput } from "../../src/output-policy/adapter.ts";
import { buildInput, displayStrings, loadArcRegister, loadArcSnapshot, loadArcSpec, loadCaseFile } from "../helpers/b5_2-cases.ts";
import type { Case } from "../helpers/b5_2-cases.ts";
import { applyPatch, deepFreeze, ROOT } from "../helpers/fixtures.ts";

type Out = {
  kind: string; codes: string[]; blocks: unknown[]; pending: { sink: string; reason: string }[];
  sourceDigest: string | null; outputDigest: string; publishable: boolean; historicalTruthVerified: boolean;
  bindings: Record<string, string | null>;
};
const adapt = (input: unknown): Out => adaptVisitorOutput(input) as unknown as Out;
const file = loadCaseFile();
const caseById = (id: string): Case => file.cases.find((c) => c.id === id) as Case;
const PREVIEW = file.scripts.PREVIEW;
const DEMO = file.scripts.DEMO;
const CONTEXT = file.defaultContext;
const MUTATE_LEDGER = [
  { op: "replace" as const, path: "/assets/1/content/serviceStatus", value: "IN_SERVICE" },
  { op: "replace" as const, path: "/assets/1/sha256", value: "17f34ef1da101f8e44b9f8cb2668a867480a783541faf2760b4a9f577690aaee" },
];

/** Adapter input from genuine B2/B3 results on the given spec, snapshot, register and script. */
function genuineInput(spec: unknown, snapshot: unknown, register: unknown, script: unknown, context: unknown = CONTEXT): Record<string, unknown> {
  const validation = validate(spec, snapshot, { mode: "STANDARD" });
  const runtime = run(spec, snapshot, script, { mode: "STANDARD", validation });
  return { spec, snapshot, script, validation, runtime, register, context };
}

test("B5.2 snapshot getter that changes after B2/B3 bound it: one read, then BLOCKED", () => {
  const input = buildInput(caseById("R03"), file);
  const plain = input.snapshot as { assets: { content: Record<string, string> }[] };
  const original = plain.assets[1].content;
  let reads = 0;
  const live = structuredClone(plain) as { assets: Record<string, unknown>[] };
  Object.defineProperty(live.assets[1], "content", {
    enumerable: true,
    get() {
      reads++;
      return { ...original, serviceStatus: "IN_SERVICE" };
    },
  });
  const out = adapt({ ...input, snapshot: live });
  assert.equal(reads, 1, "the adapter reads the caller's snapshot once");
  assert.equal(out.kind, "BLOCKED");
  assert.ok(out.codes.includes("VALIDATION_REPORT_MISMATCH"), out.codes.join(","));
  assert.deepEqual(out.blocks, []);
});

test("B5.2 proxy whose trap throws is refused without leaking text", () => {
  const input = buildInput(caseById("R03"), file);
  const hostile = new Proxy({}, { ownKeys() { throw new Error("trap"); } });
  const out = adapt({ ...input, register: hostile });
  assert.equal(out.kind, "BLOCKED");
  assert.ok(out.codes.includes("INPUT_NOT_CANONICAL"), out.codes.join(","));
  assert.deepEqual(out.blocks, []);
});

test("B5.2 unsupported primitive never reaches a visitor view", () => {
  const spec = applyPatch(loadArcSpec("arc-preview"), [{ op: "replace", path: "/graph/nodes/1/type", value: "mechanism-simulate@1" }]);
  const out = adapt(genuineInput(spec, loadArcSnapshot(), loadArcRegister(), PREVIEW));
  assert.equal(out.kind, "BLOCKED");
  assert.ok(out.codes.includes("VALIDATION_NOT_VALID"), out.codes.join(","));
});

test("B5.2 swapped resultSha256 in the supplied runtime result is BLOCKED", () => {
  const input = buildInput(caseById("R03"), file);
  const runtime = structuredClone(input.runtime) as { resultSha256: string };
  runtime.resultSha256 = "0".repeat(64);
  const out = adapt({ ...input, runtime });
  assert.equal(out.kind, "BLOCKED");
  assert.ok(out.codes.includes("RUNTIME_RESULT_MISMATCH"), out.codes.join(","));
});

test("B5.2 UNIT_SMOKE mode, unknown input fields and an over-long script are refused", () => {
  const input = buildInput(caseById("R03"), file);
  // A genuine one-object UNIT_SMOKE run (reports made in that mode), so only the mode rule can refuse it.
  const smokeSpec = applyPatch(loadArcSpec("arc-preview"), [
    { op: "replace", path: "/plan/objects", value: ["src:arc-01"] },
    { op: "replace", path: "/plan/allowedPrimitives", value: ["info-panel@1"] },
    { op: "remove", path: "/graph/nodes/1" },
    { op: "replace", path: "/graph/nodes/0/params/claimIds", value: ["clm:arc01-summary"] },
    { op: "replace", path: "/graph/stateMachine", value: { states: ["intro", "explore", "quoted"], initial: "intro", terminal: ["quoted"],
      transitions: [{ from: "intro", event: "user:start", to: "explore" }, { from: "explore", event: "n_quotes.read", to: "quoted" }] } },
  ]);
  const smokeScript = file.scripts.QUOTES;
  const smokeValidation = validate(smokeSpec, loadArcSnapshot(), { mode: "UNIT_SMOKE" });
  assert.equal(smokeValidation.verdict, "VALID");
  const smoke = adapt({
    spec: smokeSpec, snapshot: loadArcSnapshot(), script: smokeScript, validation: smokeValidation,
    runtime: run(smokeSpec, loadArcSnapshot(), smokeScript, { mode: "UNIT_SMOKE", validation: smokeValidation }),
    register: loadArcRegister(), context: { ...CONTEXT, mode: "UNIT_SMOKE" },
  });
  assert.equal(smoke.kind, "BLOCKED");
  assert.ok(smoke.codes.includes("MODE_NOT_PREVIEWABLE"), smoke.codes.join(","));
  const extra = adapt({ ...input, renderOverride: "<b>x</b>" });
  assert.equal(extra.kind, "BLOCKED");
  assert.ok(extra.codes.includes("UNKNOWN_INPUT_FIELD") || extra.codes.includes("AUTHORITY_FIELD"), extra.codes.join(","));
  const long = Array.from({ length: 51 }, () => ({ event: "user:start" }));
  const spec = loadArcSpec("arc-preview");
  const snapshot = loadArcSnapshot();
  const validation = validate(spec, snapshot, { mode: "STANDARD" });
  const tooLong = adapt({ ...input, script: long, runtime: run(spec, snapshot, long, { mode: "STANDARD", validation }) });
  assert.equal(tooLong.kind, "BLOCKED");
  assert.ok(tooLong.codes.includes("RUNTIME_REFUSED"), tooLong.codes.join(","));
});

test("B5.2 output is deterministic and the adapter never mutates its input", () => {
  const input = deepFreeze(buildInput(caseById("R03"), file));
  const a = adapt(input);
  const b = adapt(input);
  assert.equal(a.kind, "DEMO_PREVIEW");
  assert.equal(canonicalize(a), canonicalize(b));
  assert.match(a.outputDigest, /^[0-9a-f]{64}$/);
});

test("B5.2 adapter source has no I/O, clock, randomness or dynamic code", () => {
  const dir = join(ROOT, "src", "output-policy");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 0);
  const banned = [/from "node:/, /\bfetch\(/, /\beval\(/, /new Function/, /\bimport\(/, /Date\.now/, /new Date/, /Math\.random/, /\bprocess\./, /\brequire\(/];
  for (const f of files) {
    const text = readFileSync(join(dir, f), "utf8");
    for (const re of banned) assert.equal(re.test(text), false, `${f} matches ${re}`);
  }
});

test("B5.2 genuine route: B4 integrate() record binds the same B2 report and B3 result the adapter checked", () => {
  const specText = JSON.stringify(loadArcSpec("arc-preview"));
  const snapshot = loadArcSnapshot();
  const record = integrate("B5.2-ARC-PREVIEW", specText, snapshot, PREVIEW, { mode: "STANDARD" });
  const input = genuineInput(JSON.parse(specText), snapshot, loadArcRegister(), PREVIEW);
  const out = adapt(input);
  assert.equal(out.kind, "DEMO_PREVIEW");
  assert.equal(record.validation.verdict, "VALID");
  assert.equal(record.runtime.resultSha256, (input.runtime as { resultSha256: string }).resultSha256);
  assert.equal(out.bindings.runtimeResultSha256, record.runtime.resultSha256);
  assert.equal(out.bindings.validationReportSha256, record.validation.reportSha256);
  assert.equal(out.bindings.specSha256, record.inputs.specSha256);
  assert.equal(out.bindings.snapshotSha256, record.inputs.snapshotSha256);
});

test("B5.2 two-record DEMO_SIMULATION: quotes preview, questions held, change and revocation fail closed", () => {
  const snapshot = loadArcSnapshot();
  const register = loadArcRegister();
  const preview = adapt(genuineInput(loadArcSpec("arc-preview"), snapshot, register, PREVIEW));
  assert.equal(preview.kind, "DEMO_PREVIEW");
  assert.ok(displayStrings(preview).includes("FICTIONAL SYNTHETIC / NOT HISTORICAL FACT"));

  const demoSpec = loadArcSpec("arc-demo");
  const demo = adapt(genuineInput(demoSpec, snapshot, register, DEMO));
  assert.equal(demo.kind, "NEEDS_REVIEW");
  assert.deepEqual(demo.blocks, []);
  const questionSinks = demo.pending.filter((x) => /questions\/[01]\/text$/.test(x.sink));
  assert.equal(questionSinks.length, 2, JSON.stringify(demo.pending));

  const changed = adapt(genuineInput(demoSpec, applyPatch(snapshot, MUTATE_LEDGER), register, DEMO));
  assert.equal(changed.kind, "BLOCKED", "a directly cited field that changed no longer matches its locator");
  assert.notEqual(changed.sourceDigest, demo.sourceDigest);

  const revoked = adapt(genuineInput(demoSpec, snapshot, applyPatch(register, [{ op: "replace", path: "/sources/1/status", value: ["DEMO_OWNED", "REVOKED"] }]), DEMO));
  assert.equal(revoked.kind, "BLOCKED");
  assert.ok(revoked.codes.includes("RIGHTS_REVOKED"));
  const restored = adapt(genuineInput(loadArcSpec("arc-preview"), snapshot,
    applyPatch(register, [{ op: "replace", path: "/sources/1/status", value: ["DEMO_OWNED", "REVOKED", "DEMO_OWNED"] }]), PREVIEW));
  assert.equal(restored.kind, "NEEDS_REVIEW", "restoring rights never re-approves");
  assert.ok(restored.codes.includes("RIGHTS_RESTORED_PENDING_REVIEW"));

  for (const o of [preview, demo, changed, revoked, restored]) {
    assert.equal(o.publishable, false);
    assert.equal(o.historicalTruthVerified, false);
    assert.ok(["DEMO_PREVIEW", "NEEDS_REVIEW", "BLOCKED"].includes(o.kind));
  }
});
