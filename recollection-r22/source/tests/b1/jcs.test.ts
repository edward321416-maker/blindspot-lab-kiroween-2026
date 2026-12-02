// B1: integer-only JCS subset must reproduce all 13 frozen vectors from the independent Python oracle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize, canonicalSha256, JcsError, sha256Hex } from "../../src/contract/jcs.ts";
import { readJson } from "../helpers/fixtures.ts";

interface Vector { id: string; input: string; canonical?: string; sha256?: string; error?: string }
const vectors = (readJson("tests/fixtures/oracle/jcs-vectors.json") as { vectors: Vector[] }).vectors;

test("frozen oracle has exactly 13 JCS vectors", () => {
  assert.equal(vectors.length, 13);
});

for (const v of vectors) {
  test(`JCS vector ${v.id}`, () => {
    const parsed: unknown = JSON.parse(v.input);
    if (v.error !== undefined) {
      assert.throws(() => canonicalize(parsed), (e: unknown) => e instanceof JcsError && e.code === v.error);
      return;
    }
    const canonical = canonicalize(parsed);
    assert.equal(canonical, v.canonical);
    assert.equal(sha256Hex(canonical), v.sha256);
    assert.equal(canonicalize(JSON.parse(canonical)), canonical, "canonical form is idempotent");
  });
}

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof JcsError) return e.code;
    throw e;
  }
  return "NO_ERROR";
};

test("values outside the integer-only subset fail with deterministic codes", () => {
  assert.equal(code(() => canonicalize(Number.NaN)), "NON_INTEGER_NUMBER");
  assert.equal(code(() => canonicalize([Number.POSITIVE_INFINITY])), "NON_INTEGER_NUMBER");
  assert.equal(code(() => canonicalize({ a: 0.5 })), "NON_INTEGER_NUMBER");
  assert.equal(code(() => canonicalize(JSON.parse('"\\ud800"'))), "INVALID_STRING");
  assert.equal(code(() => canonicalize({ [JSON.parse('"\\udfff"')]: 1 })), "INVALID_STRING");
  assert.equal(code(() => canonicalize(undefined)), "UNSUPPORTED_VALUE");
  assert.equal(code(() => canonicalize([1n])), "UNSUPPORTED_VALUE");
  assert.equal(code(() => canonicalize({ d: new Date(0) })), "UNSUPPORTED_VALUE");
  assert.equal(code(() => canonicalize({ f: () => 1 })), "UNSUPPORTED_VALUE");
});

test("error paths are JSON pointers", () => {
  try {
    canonicalize({ a: [1, { "b/c": 1.5 }] });
    assert.fail("expected error");
  } catch (e) {
    assert.ok(e instanceof JcsError);
    assert.equal(e.path, "/a/1/b~1c");
  }
});

test("deep nesting is bounded instead of exhausting the stack", () => {
  let deep: unknown = 1;
  for (let i = 0; i < 40; i++) deep = [deep];
  assert.equal(code(() => canonicalize(deep)), "BOUND_EXCEEDED");
  let ok: unknown = 1;
  for (let i = 0; i < 32; i++) ok = [ok];
  assert.equal(code(() => canonicalize(ok)), "NO_ERROR");
});

test("negative zero, null-prototype objects and __proto__ keys canonicalize as data", () => {
  assert.equal(canonicalize(-0), "0");
  const np = Object.create(null) as Record<string, unknown>;
  np.b = 1;
  np.a = true;
  assert.equal(canonicalize(np), '{"a":true,"b":1}');
  assert.equal(canonicalize(JSON.parse('{"__proto__":1,"a":2}')), '{"__proto__":1,"a":2}');
});

test("hash depends only on canonical form, not key order or whitespace", () => {
  assert.equal(canonicalSha256(JSON.parse('{ "b": [1, 2], "a": "x" }')), canonicalSha256({ a: "x", b: [1, 2] }));
});
