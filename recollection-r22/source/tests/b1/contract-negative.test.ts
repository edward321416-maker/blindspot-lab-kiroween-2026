// B1 negative tests beyond the frozen oracle: nested privileged fields, unknown keys and versions, malformed graphs,
// unsupported canonical data, input mutation, single-object publish bypass, duplicate keys and parser limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize } from "../../src/contract/jcs.ts";
import { parseJsonText, validateSnapshotContract, validateSpecContract, validateSpecText } from "../../src/contract/spec.ts";
import { applyPatch, deepFreeze, loadBase, loadSnapshot } from "../helpers/fixtures.ts";

const two = (): Record<string, unknown> => loadBase("two-object") as Record<string, unknown>;
const codes = (spec: unknown, mode: "STANDARD" | "UNIT_SMOKE" = "STANDARD"): string[] => validateSpecContract(spec, { mode }).codes;

test("privileged names are rejected at any depth, including inside unknown subtrees", () => {
  for (const [path, value] of [
    ["/claims/0/approval", { decision: "APPROVE" }],
    ["/graph/nodes/0/params/publication", { status: "PUBLISHED" }],
    ["/plan/publishStatus", "PUBLISHED"],
    ["/specSha256", "0".repeat(64)],
    ["/publishable", true],
  ] as const) {
    assert.deepEqual(codes(applyPatch(two(), [{ op: "add", path, value }])), ["PRIVILEGED_FIELD"], path);
  }
  const hidden = applyPatch(two(), [{ op: "add", path: "/plan/extra", value: { nested: { curatorApproval: { decision: "APPROVE" } } } }]);
  assert.deepEqual(codes(hidden), ["PRIVILEGED_FIELD", "UNKNOWN_FIELD"]);
});

test("unknown fields are rejected at every level", () => {
  for (const path of ["/x", "/claims/0/confidence", "/plan/audience/region", "/graph/nodes/1/params/speed", "/graph/stateMachine/timeoutMs"]) {
    assert.deepEqual(codes(applyPatch(two(), [{ op: "add", path, value: 1 }])), ["UNKNOWN_FIELD"], path);
  }
});

test("unsupported or missing schemaVersion fails closed before anything else is read", () => {
  for (const v of ["0.1", "0.3", "", 0.2, null]) {
    assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/schemaVersion", value: v }])), ["UNSUPPORTED_SCHEMA_VERSION"], String(v));
  }
  const missing = two();
  delete missing.schemaVersion;
  missing.curatorApproval = { decision: "APPROVE" };
  assert.deepEqual(codes(missing), ["UNSUPPORTED_SCHEMA_VERSION"]);
  assert.deepEqual(codes([]), ["SCHEMA_INVALID"]);
});

test("malformed graph and claims are rejected structurally", () => {
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/graph/nodes", value: {} }])), ["SCHEMA_INVALID"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/graph/stateMachine/transitions/0/event", value: "n_enc encoded" }])), ["SCHEMA_INVALID"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/graph/edges", value: Array(13).fill({ from: "n_a.x", to: "n_b.y" }) }])), ["BOUND_EXCEEDED"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "remove", path: "/graph/nodes/0/params" }])), ["SCHEMA_INVALID"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/claims/1/id", value: "clm:box-title" }])), ["SCHEMA_INVALID"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "remove", path: "/claims/0/status" }])), ["SCHEMA_INVALID"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/claims/0/claimKind", value: "VERIFIED_TRUTH" }])), ["SCHEMA_INVALID"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/plan/allowedPrimitives/0", value: "mechanism-simulate@1" }])), ["PRIMITIVE_NOT_ALLOWED"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/graph/nodes/0/type", value: "constructor" }])), ["PRIMITIVE_NOT_ALLOWED"]);
});

test("values outside the canonical subset are rejected and get no hash", () => {
  const lone = applyPatch(two(), [{ op: "replace", path: "/claims/0/statement", value: JSON.parse('"bad \\ud800 text"') }]);
  const r = validateSpecContract(lone, { mode: "STANDARD" });
  assert.deepEqual(r.codes, ["INVALID_STRING"]);
  assert.equal(r.specSha256, null);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/graph/nodes/1/params/maxInputLen", value: Number.POSITIVE_INFINITY }])), ["NON_INTEGER_NUMBER"]);
  assert.deepEqual(codes(applyPatch(two(), [{ op: "replace", path: "/graph/nodes/1/params/maxInputLen", value: 2 ** 53 }])), ["NON_INTEGER_NUMBER"]);
});

test("validation never mutates its input and is deterministic", () => {
  const spec = deepFreeze(two());
  const before = canonicalize(spec);
  const a = validateSpecContract(spec, { mode: "STANDARD" });
  const b = validateSpecContract(spec, { mode: "STANDARD" });
  assert.equal(canonicalize(spec), before);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.match(a.specSha256 ?? "", /^[0-9a-f]{64}$/);
});

test("a spec cannot turn itself into a one-object smoke test or a publishable artifact", () => {
  const one = loadBase("one-object");
  assert.deepEqual(codes(one), ["OBJECT_COUNT_OUT_OF_RANGE"]);
  assert.deepEqual(codes(applyPatch(one, [{ op: "add", path: "/mode", value: "UNIT_SMOKE" }])), ["OBJECT_COUNT_OUT_OF_RANGE", "UNKNOWN_FIELD"]);
  assert.deepEqual(codes(applyPatch(one, [{ op: "add", path: "/publishable", value: true }])), ["OBJECT_COUNT_OUT_OF_RANGE", "PRIVILEGED_FIELD"]);
  assert.deepEqual(codes(one, "UNIT_SMOKE"), []);
  assert.throws(() => validateSpecContract(one, { mode: "PUBLISH" as never }), TypeError);
});

test("strict text parsing rejects duplicate keys, bad JSON, deep nesting and oversize input", () => {
  assert.deepEqual(validateSpecText('{"schemaVersion":"0.2","schemaVersion":"0.1"}', { mode: "STANDARD" }).codes, ["DUPLICATE_KEY"]);
  assert.deepEqual(validateSpecText('{"a":{"k":1,"\\u006b":2}}', { mode: "STANDARD" }).codes, ["DUPLICATE_KEY"]);
  assert.deepEqual(parseJsonText('{"a":[{"k":1},{"k":2}]}').issues, [], "same key in sibling objects is fine");
  assert.deepEqual(validateSpecText('{"schemaVersion":"0.2",', { mode: "STANDARD" }).codes, ["INVALID_JSON"]);
  assert.deepEqual(validateSpecText("[".repeat(100) + "]".repeat(100), { mode: "STANDARD" }).codes, ["BOUND_EXCEEDED"]);
  assert.deepEqual(validateSpecText(JSON.stringify({ pad: "x".repeat(270_000) }), { mode: "STANDARD" }).codes, ["BOUND_EXCEEDED"]);
  const textResult = validateSpecText(JSON.stringify(two()), { mode: "STANDARD" });
  assert.deepEqual(textResult.codes, []);
  assert.equal(textResult.specSha256, validateSpecContract(two(), { mode: "STANDARD" }).specSha256);
  const base = JSON.stringify(two());
  const withLen = (lit: string): string[] => validateSpecText(base.replace('"maxInputLen":12', `"maxInputLen":${lit}`), { mode: "STANDARD" }).codes;
  assert.deepEqual(withLen("12.0000000000000001"), ["NON_INTEGER_NUMBER"], "JSON.parse would round this to 12");
  assert.deepEqual(withLen("1.25e1"), ["NON_INTEGER_NUMBER"]);
  assert.deepEqual(withLen("12.0"), [], "integral literal is accepted");
  assert.deepEqual(withLen("1.2e1"), [], "integral literal is accepted");
});

test("__proto__ in untrusted text is an unknown field and never pollutes prototypes", () => {
  const text = JSON.stringify(two()).replace('"specId"', '"__proto__":{"polluted":true},"specId"');
  assert.deepEqual(validateSpecText(text, { mode: "STANDARD" }).codes, ["UNKNOWN_FIELD"]);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const snap = applyPatch(loadSnapshot(), []);
  ((snap as { assets: { content: Record<string, unknown> }[] }).assets[0].content as Record<string, unknown>)["constructor"] = "x";
  assert.deepEqual(validateSnapshotContract(snap).codes, ["SCHEMA_INVALID"]);
});
