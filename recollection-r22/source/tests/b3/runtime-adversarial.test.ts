// B3 adversarial tests: forged or detached validation, mutation after validation, rights, unauthorized events,
// malicious visitor input, step and output limits, determinism, purity, and no confident feedback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize, canonicalSha256, sha256Hex } from "../../src/contract/jcs.ts";
import { MAX_STEPS, run } from "../../src/runtime/run.ts";
import type { RuntimeResult } from "../../src/runtime/run.ts";
import { validate } from "../../src/validator/validate.ts";
import { applyPatch, deepFreeze, loadBase, loadSnapshot, ROOT } from "../helpers/fixtures.ts";
import type { PatchOp } from "../helpers/fixtures.ts";

const two = (): Record<string, unknown> => loadBase("two-object") as Record<string, unknown>;
const snap = (): Record<string, unknown> => loadSnapshot() as Record<string, unknown>;
const START = { event: "user:start" };
const E2E = [START, { node: "n_info" }, { node: "n_enc", input: { text: "bad cafe" } }, { node: "n_cmp" }, { node: "n_research" }];

/** Validate exactly as a trusted harness would, then run. */
function honest(spec: unknown, snapshot: unknown, script: unknown, mode: "STANDARD" | "UNIT_SMOKE" = "STANDARD"): RuntimeResult {
  return run(spec, snapshot, script, { mode, validation: validate(spec, snapshot, { mode }) });
}
const refusal = (r: RuntimeResult): unknown => [r.error, r.errorDetail?.reason ?? null, r.steps.length];

test("baseline E2E succeeds", () => {
  const r = honest(two(), snap(), E2E);
  assert.equal(r.error, null);
  assert.equal(r.terminalReached, true);
  assert.equal(r.firstErrorStep, null);
});

test("forged, detached or missing validation reports are refused", () => {
  const spec = two();
  const real = validate(spec, snap(), { mode: "STANDARD" });
  const forged = { ...real, issues: [], codes: [], verdict: "VALID", reportSha256: "0".repeat(64) };
  assert.deepEqual(refusal(run(spec, snap(), E2E, { mode: "STANDARD", validation: forged })), ["RUNTIME_REFUSED_UNVALIDATED", "VALIDATION_MISMATCH", 0]);
  assert.deepEqual(refusal(run(spec, snap(), E2E, { mode: "STANDARD", validation: { verdict: "VALID", validated: true } })),
    ["RUNTIME_REFUSED_UNVALIDATED", "VALIDATION_MISMATCH", 0]);
  assert.deepEqual(refusal(run(spec, snap(), E2E, { mode: "STANDARD" })), ["RUNTIME_REFUSED_UNVALIDATED", "VALIDATION_MISSING", 0]);
  const smoke = validate(loadBase("one-object"), snap(), { mode: "UNIT_SMOKE" });
  assert.deepEqual(refusal(run(spec, snap(), E2E, { mode: "STANDARD", validation: smoke })), ["RUNTIME_REFUSED_UNVALIDATED", "VALIDATION_MISMATCH", 0]);
});

test("model-authored validated or publishable flags inside the spec are refused", () => {
  for (const [path, value] of [["/validated", true], ["/publishable", true], ["/verification", { overall: "PASS" }]] as const) {
    const spec = applyPatch(two(), [{ op: "add", path, value }]);
    const r = honest(spec, snap(), E2E);
    assert.equal(r.error, "RUNTIME_REFUSED_UNVALIDATED", path);
    assert.equal(r.errorDetail?.verdict, "REJECTED", path);
  }
});

test("spec or snapshot changed after validation is refused before any primitive runs", () => {
  const spec = two();
  const snapshot = snap();
  const validation = validate(spec, snapshot, { mode: "STANDARD" });
  const tamperedSpec = applyPatch(spec, [{ op: "replace", path: "/graph/nodes/1/params/maxInputLen", value: 32 }]);
  assert.deepEqual(refusal(run(tamperedSpec, snapshot, E2E, { mode: "STANDARD", validation })), ["RUNTIME_REFUSED_UNVALIDATED", "VALIDATION_MISMATCH", 0]);
  const content = { ...(snapshot as { assets: { content: Record<string, string> }[] }).assets[0].content, notes: "edited after validation" };
  const tamperedSnap = applyPatch(snapshot, [
    { op: "replace", path: "/assets/0/content/notes", value: "edited after validation" },
    { op: "replace", path: "/assets/0/sha256", value: canonicalSha256(content) },
  ]);
  assert.deepEqual(refusal(run(spec, tamperedSnap, E2E, { mode: "STANDARD", validation })), ["RUNTIME_REFUSED_UNVALIDATED", "VALIDATION_MISMATCH", 0]);
  const staleHash = applyPatch(snapshot, [{ op: "replace", path: "/assets/0/content/notes", value: "edited, hash not updated" }]);
  const r = run(spec, staleHash, E2E, { mode: "STANDARD", validation });
  assert.deepEqual([r.error, r.errorDetail?.verdict, r.errorDetail?.codes], ["RUNTIME_REFUSED_UNVALIDATED", "REJECTED", ["SOURCE_HASH_MISMATCH"]]);
});

test("B2 verdicts are preserved, never remapped to a run", () => {
  const blocked = honest(two(), applyPatch(snap(), [{ op: "replace", path: "/assets/1/license", value: "NoC-US" }]), E2E);
  assert.deepEqual([blocked.error, blocked.errorDetail?.verdict, blocked.errorDetail?.codes], ["RUNTIME_REFUSED_UNVALIDATED", "BLOCKED", ["RIGHTS_NOT_ALLOWLISTED"]]);
  const unsupported = honest(applyPatch(two(), [{ op: "remove", path: "/claims/0/locator" }]), snap(), E2E);
  assert.deepEqual([unsupported.error, unsupported.errorDetail?.verdict, unsupported.errorDetail?.codes],
    ["RUNTIME_REFUSED_UNVALIDATED", "NEEDS_MORE_EVIDENCE", ["MISSING_LOCATOR"]]);
  const shakyInference = honest(applyPatch(two(), [{ op: "replace", path: "/claims/3/derivedFrom", value: ["clm:box-use-unknown"] }]), snap(), E2E);
  assert.deepEqual([shakyInference.error, shakyInference.errorDetail?.codes], ["RUNTIME_REFUSED_UNVALIDATED", ["UNSUPPORTED_INFERENCE"]]);
  const unknownPrimitive = honest(applyPatch(two(), [{ op: "replace", path: "/graph/nodes/0/type", value: "mechanism-simulate@1" }]), snap(), E2E);
  assert.deepEqual([unknownPrimitive.error, unknownPrimitive.errorDetail?.codes], ["RUNTIME_REFUSED_UNVALIDATED", ["PRIMITIVE_NOT_ALLOWED"]]);
  for (const r of [blocked, unsupported, shakyInference, unknownPrimitive]) assert.equal(r.steps.length, 0);
});

test("unauthorized events and malformed actions are refused before execution", () => {
  const at = (script: unknown[]): unknown => refusal(honest(two(), snap(), script));
  assert.deepEqual(at([START, { event: "publish" }]), ["SCRIPT_UNAUTHORIZED_EVENT", "ONLY_USER_START_EVENT", 0]);
  assert.deepEqual(at([{ event: "n_cmp.compared" }]), ["SCRIPT_UNAUTHORIZED_EVENT", "ONLY_USER_START_EVENT", 0]);
  assert.deepEqual(at([{ event: "user:start", approve: true }]), ["SCRIPT_INVALID", "UNEXPECTED_FIELD", 0]);
  assert.deepEqual(at([{ node: "n_info", publish: true }]), ["SCRIPT_INVALID", "UNEXPECTED_FIELD", 0]);
  assert.deepEqual(at([{ node: "publisher" }]), ["SCRIPT_INVALID", "UNKNOWN_NODE", 0]);
  assert.deepEqual(at([{ node: "constructor" }]), ["SCRIPT_INVALID", "UNKNOWN_NODE", 0]);
  assert.deepEqual(at([{ node: "n_enc" }]), ["SCRIPT_INVALID", "INVALID_INPUT", 0]);
  assert.deepEqual(at([{ node: "n_enc", input: { text: "ACE", code: "x" } }]), ["SCRIPT_INVALID", "INVALID_INPUT", 0]);
  assert.deepEqual(at([{ node: "n_enc", input: { text: "A".repeat(1001) } }]), ["SCRIPT_INVALID", "INVALID_INPUT", 0]);
  assert.deepEqual(at([{ node: "n_research", input: { answer: "CORRECT" } }]), ["SCRIPT_INVALID", "INPUT_NOT_ACCEPTED", 0]);
  assert.deepEqual(at([{}]), ["SCRIPT_INVALID", "MISSING_EVENT_OR_NODE", 0]);
  assert.deepEqual(at(["user:start"]), ["SCRIPT_INVALID", "NOT_OBJECT", 0]);
  assert.deepEqual(refusal(honest(two(), snap(), { 0: START, length: 1 })), ["SCRIPT_INVALID", "NOT_ARRAY", 0]);
});

test("malicious visitor text is never echoed; failed steps emit no event and no transition", () => {
  const r = honest(two(), snap(), [START, { node: "n_enc", input: { text: "<script>alert(1)</script>" } }, { node: "n_enc", input: { text: "javascript:x" } }]);
  assert.equal(r.error, null);
  assert.deepEqual(r.steps.slice(1).map((s) => [s.error, s.output, s.event, s.toState]), [["INPUT_TOO_LONG", null, null, "explore"], ["UNSUPPORTED_SYMBOL", null, null, "explore"]]);
  assert.equal(canonicalize(r).includes("<script>"), false);
  const nonAscii = honest(two(), snap(), [START, { node: "n_enc", input: { text: "\u0410CE" } }]);
  assert.equal(nonAscii.steps[1].error, "UNSUPPORTED_SYMBOL");
  const empty = honest(two(), snap(), [START, { node: "n_enc", input: { text: "" } }]);
  assert.equal(empty.steps[1].error, "EMPTY_INPUT");
});

test("step limit: exactly 50 runs on a self-loop, 51 is refused before execution", () => {
  const loopSpec = applyPatch(two(), [{ op: "add", path: "/graph/stateMachine/transitions/-", value: { from: "explore", event: "n_info.read", to: "explore" } }]);
  const fifty = [START, ...Array.from({ length: MAX_STEPS - 1 }, () => ({ node: "n_info" }))];
  const ok = honest(loopSpec, snap(), fifty);
  assert.deepEqual([ok.error, ok.steps.length, ok.stateTrace.length, ok.finalState], [null, 50, 51, "explore"]);
  assert.ok(ok.steps.slice(1).every((s) => s.fromState === "explore" && s.toState === "explore"));
  const tooMany = honest(loopSpec, snap(), [...fifty, { node: "n_info" }]);
  assert.deepEqual([tooMany.error, tooMany.errorDetail, tooMany.steps.length], ["STEP_LIMIT", { length: 51, max: 50 }, 0]);
  assert.deepEqual(refusal(honest(loopSpec, snap(), Array.from({ length: 100_000 }, () => ({ node: "n_info" })))), ["STEP_LIMIT", null, 0]);
});

test("total output is bounded: oversize traces stop with OUTPUT_LIMIT", () => {
  // 3-byte UTF-8 characters: 8 statements x ~1.15 KB per info-panel step overflow 256 KiB well before 50 steps.
  const long = (k: string): string => `기록 ${k} ` + "가".repeat(380) + ".";
  const ids = Array.from({ length: 8 }, (_, i) => `clm:pad-${i}`);
  const padClaims = ids.map((id, i) => ({ id, statement: long(String(i)), claimKind: "UNKNOWN", status: "PROPOSED" }));
  const patch: PatchOp[] = [
    ...padClaims.map((c) => ({ op: "add" as const, path: "/claims/-", value: c })),
    { op: "replace", path: "/graph/nodes/0/params/claimIds", value: ids },
    { op: "add", path: "/graph/stateMachine/transitions/-", value: { from: "explore", event: "n_info.read", to: "explore" } },
  ];
  const spec = applyPatch(two(), patch);
  const r = honest(spec, snap(), [START, ...Array.from({ length: 49 }, () => ({ node: "n_info" }))]);
  assert.equal(r.error, "OUTPUT_LIMIT");
  assert.ok(r.steps.length > 0 && r.steps.length < 50);
  assert.ok(Buffer.byteLength(canonicalize(r.steps), "utf8") <= 262_144);
});

test("deterministic: identical inputs give byte-identical canonical results", () => {
  const a = honest(two(), snap(), E2E);
  const b = honest(two(), snap(), E2E);
  assert.equal(canonicalize(a), canonicalize(b));
  assert.equal(a.resultSha256, sha256Hex(canonicalize(a.steps)));
});

test("pure: caller inputs are never mutated and frozen inputs work; no network", () => {
  const spec = deepFreeze(two());
  const snapshot = deepFreeze(snap());
  const script = deepFreeze(structuredClone(E2E));
  const validation = deepFreeze(validate(spec, snapshot, { mode: "STANDARD" }));
  const before = canonicalize([spec, snapshot, script, validation]);
  let fetchCalls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    fetchCalls++;
    throw new Error("network access attempted");
  }) as typeof fetch;
  let r: RuntimeResult;
  try {
    r = run(spec, snapshot, script, { mode: "STANDARD", validation });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(r.error, null);
  assert.equal(fetchCalls, 0);
  assert.equal(canonicalize([spec, snapshot, script, validation]), before);
  assert.throws(() => run(spec, snapshot, script, { mode: "PUBLISH" as never, validation }), TypeError);
});

test("hostile objects such as getters that change between reads cannot slip past validation", () => {
  let reads = 0;
  const spec = two();
  const graph = spec.graph as Record<string, unknown>;
  const nodes = graph.nodes;
  Object.defineProperty(graph, "nodes", { enumerable: true, get: () => (reads++ === 0 ? nodes : [{ id: "n_x", type: "mechanism-simulate@1", params: {} }]) });
  const validation = validate(two(), snap(), { mode: "STANDARD" });
  const r = run(spec, snap(), E2E, { mode: "STANDARD", validation });
  assert.equal(r.error, null, "runtime executes its own single-read canonical copy");
  assert.equal(reads, 1);
  assert.ok(r.steps.every((s) => s.primitive === null || s.primitive.endsWith("@1") && s.primitive !== "mechanism-simulate@1"));
});

test("research-task never produces answers, correctness or feedback", () => {
  const r = honest(two(), snap(), E2E);
  const research = r.steps.find((s) => s.node === "n_research")?.output as Record<string, unknown>;
  assert.deepEqual(Object.keys(research).sort(), ["nodeId", "questions", "suggestedEvidence", "type"]);
  const text = canonicalize(r);
  for (const word of ["CORRECT", "INCORRECT", "feedback", "answer", "historicallyVerified\":true", "publishable\":true"]) assert.equal(text.includes(word), false, word);
});

test("P2_OVERBLOCKING is preserved, not bypassed: ordinary 'Data:' prose is still refused at the runtime boundary", () => {
  const r = honest(applyPatch(two(), [{ op: "replace", path: "/claims/1/statement", value: "Data: the record lists a date." }]), snap(), E2E);
  assert.deepEqual([r.error, r.errorDetail?.codes], ["RUNTIME_REFUSED_UNVALIDATED", ["UNSAFE_TEXT"]]);
});

test("runtime source has no network, filesystem, process or dynamic-code access", () => {
  const dir = join(ROOT, "src", "runtime");
  for (const f of readdirSync(dir)) {
    const src = readFileSync(join(dir, f), "utf8");
    assert.doesNotMatch(src, /from "node:(?:fs|http|https|net|dgram|tls|child_process|worker_threads|vm)"|\bfetch\(|\beval\(|new Function|import\(|Date\.now|Math\.random|performance\./, f);
  }
});
