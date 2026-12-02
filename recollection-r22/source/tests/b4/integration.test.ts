// B4 synthetic end-to-end integration: F1 smoke, F2 two-object E2E, F3 fail-closed negatives, plus binding,
// cross-stage, determinism, purity and committed-evidence checks over the whole pipeline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize } from "../../src/contract/jcs.ts";
import { canonicalEvidence, integrate } from "../../src/integration/pipeline.ts";
import type { IntegrationRecord } from "../../src/integration/pipeline.ts";
import { checkScenario, crossStage, E2E_SCRIPT, EVIDENCE_PATH, evidenceText, rawSpec, SCENARIOS } from "../helpers/integration-scenarios.ts";
import { deepFreeze, loadSnapshot, readJson, ROOT } from "../helpers/fixtures.ts";

for (const s of SCENARIOS) {
  test(`${s.id} ${s.title}`, () => {
    assert.deepEqual(checkScenario(s, s.build()), []);
  });
}

const buildAll = (): Record<string, IntegrationRecord> => Object.fromEntries(SCENARIOS.map((s) => [s.id, s.build()]));

test("scenario set: F1 2, F2 1, F3 20, unique ids; every F3 case except the F3-12 limitation fails closed", () => {
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
  assert.deepEqual([...new Set(SCENARIOS.map((s) => s.group))], ["F1", "F2", "F3"]);
  assert.deepEqual(["F1", "F2", "F3"].map((g) => SCENARIOS.filter((s) => s.group === g).length), [2, 1, 20]);
  const f3 = SCENARIOS.filter((s) => s.group === "F3");
  assert.deepEqual(f3.filter((s) => s.expect.executed).map((s) => s.id), ["F3-12"]);
  for (const s of f3.filter((x) => x.id !== "F3-12")) assert.notEqual(s.expect.runtimeError, null, `${s.id} must fail closed`);
});

test("evidence binds the exact frozen fixture bytes and reproduces B3 evidence for the shared frozen cases", () => {
  const manifest = readJson("reports/evidence/B0_FROZEN_MANIFEST.json") as { files: Record<string, string> };
  const r = buildAll();
  assert.equal(r["F2-01"].inputs.specTextSha256, manifest.files["tests/fixtures/specs/two-object.json"]);
  assert.equal(r["F1-01"].inputs.specTextSha256, manifest.files["tests/fixtures/specs/one-object.json"]);
  assert.deepEqual(crossStage(Object.values(r)).map((c) => [c.scenario, c.b3Case, c.mismatched]),
    [["F1-01", "R04", []], ["F2-01", "R01", []], ["F3-20", "R03", []]]);
});

test("tamper records show what B3 actually received", () => {
  const r = buildAll();
  for (const id of ["F3-05", "F3-06"]) {
    assert.notEqual(r[id].runtime.specSha256, null, id);
    assert.notEqual(r[id].runtime.specSha256, r[id].inputs.specSha256, id);
    assert.equal(r[id].runtime.suppliedReportSha256, r[id].validation.reportSha256, id);
  }
  assert.notEqual(r["F3-16"].runtime.suppliedReportSha256, r["F3-16"].validation.reportSha256);
  assert.equal(r["F3-16"].runtime.validationReportSha256, r["F3-16"].validation.reportSha256);
  assert.equal(r["F3-17"].runtime.suppliedReportSha256, "a".repeat(64));
  assert.equal(r["F3-17"].runtime.validationReportSha256, r["F3-17"].validation.reportSha256);
  assert.notEqual(r["F3-18"].runtime.snapshotSha256, r["F3-18"].inputs.snapshotSha256);
  assert.equal(r["F3-18"].runtime.specSha256, r["F3-18"].inputs.specSha256);
  assert.deepEqual([r["F3-19"].validation.mode, r["F3-19"].mode], ["UNIT_SMOKE", "STANDARD"]);
});

test("evidence is deterministic: two full builds are byte-identical", () => {
  const a = canonicalEvidence(SCENARIOS.map((s) => s.build()));
  const b = canonicalEvidence(SCENARIOS.map((s) => s.build()));
  assert.equal(a, b);
  assert.equal(evidenceText(), evidenceText());
});

test("pipeline is pure: frozen inputs, no mutation, no network, no publication artifacts", () => {
  const text = rawSpec("two-object");
  const snapshot = deepFreeze(loadSnapshot());
  const script = deepFreeze(structuredClone(E2E_SCRIPT));
  const before = canonicalize([snapshot, script]);
  let fetchCalls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    fetchCalls++;
    throw new Error("network access attempted");
  }) as typeof fetch;
  let records: IntegrationRecord[];
  try {
    records = SCENARIOS.map((s) => s.build());
    records.push(integrate("purity", text, snapshot, script, { mode: "STANDARD" }));
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(fetchCalls, 0);
  assert.equal(canonicalize([snapshot, script]), before);
  const all = canonicalEvidence(records);
  for (const forbidden of ["\"publishable\":true", "\"historicallyVerified\":true", "curatorApproval", "<script", "CORRECT"]) {
    assert.equal(all.includes(forbidden), false, forbidden);
  }
  assert.throws(() => integrate("bad-mode", text, snapshot, script, { mode: "PUBLISH" as never }), TypeError);
  assert.throws(() => integrate("", text, snapshot, script, { mode: "STANDARD" }), TypeError);
});

test("integration source has no network, filesystem, process, clock, randomness or dynamic code", () => {
  const dir = join(ROOT, "src", "integration");
  for (const f of readdirSync(dir)) {
    const src = readFileSync(join(dir, f), "utf8");
    assert.doesNotMatch(src, /from "node:(?:fs|http|https|net|dgram|tls|child_process|worker_threads|vm)"|\bfetch\(|\beval\(|new Function|import\(|Date\.now|new Date|Math\.random|process\./, f);
  }
});

test("committed evidence file equals a fresh deterministic build (no manual artifact editing)", () => {
  const text = readFileSync(join(ROOT, EVIDENCE_PATH), "utf8");
  assert.equal(text, evidenceText());
  const e = JSON.parse(text) as { summary: { scenarios: number; pass: number }; frozenFixtures: { matchesManifest: boolean }[];
    crossStage: { mismatched: string[] }[] };
  assert.equal(e.summary.pass, e.summary.scenarios);
  assert.equal(e.frozenFixtures.length, 9);
  assert.ok(e.frozenFixtures.every((f) => f.matchesManifest));
  assert.ok(e.crossStage.every((c) => c.mismatched.length === 0));
});
