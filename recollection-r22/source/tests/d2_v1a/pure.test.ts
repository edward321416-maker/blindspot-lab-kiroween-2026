// D2-V1A pure contract checks (src/demo-editorial): receipt verification, language and witness gates, source scan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalSha256 } from "../../src/contract/jcs.ts";
import { demoAction, evaluateDemo, initialDemoState, loadDemoTrusted } from "../../src/demo-editorial/demo.ts";
import type { DemoState, DemoTrusted } from "../../src/demo-editorial/demo.ts";
import { loadTrusted } from "../../tools/local-viewer/server.ts";
import { readJson, ROOT } from "../helpers/fixtures.ts";
import { caseOf } from "../helpers/d2_v1a-steps.ts";

const editorial = readJson("viewer/demo-editorial.json") as Record<string, any>;
const trusted = (ed: Record<string, any> = editorial, specV1Text?: string): DemoTrusted => loadDemoTrusted(loadTrusted(), structuredClone(ed), specV1Text);
function reviewed(t: DemoTrusted): DemoState {
  const s0 = initialDemoState();
  const r = demoAction(t, s0, { action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, s0).draftsDigest });
  assert.equal(r.status, 200, r.error);
  return r.state;
}
const rehash = (rc: Record<string, any>): Record<string, any> => {
  const { receiptDigest: _d, ...b } = rc;
  return { ...rc, receiptDigest: canonicalSha256(b) };
};
const withReceipt = (s: DemoState, q: string, f: (r: Record<string, any>) => Record<string, any>): DemoState =>
  ({ ...s, receipts: s.receipts.map((r: any) => (r.questionId === q ? f(structuredClone(r)) : r)) }) as DemoState;

test("D2-V1A baseline: reviewed state shows two questions, pending state shows none", () => {
  const t = trusted();
  assert.equal(evaluateDemo(t, initialDemoState()).views.length, 0);
  assert.equal(evaluateDemo(t, reviewed(t)).views.length, 2);
});

test("D2-V1A Q03 a different literal or hash makes a receipt stale", () => {
  const p = caseOf("Q03").pure as Record<string, string>;
  const t = trusted();
  const s = withReceipt(reviewed(t), "Q1", (r) => rehash({ ...r, [p.tamperReceiptField]: "0".repeat(64) }));
  const e = evaluateDemo(t, s);
  assert.ok(e.receiptChecks.Q1.reasons.includes(p.expectReason), e.receiptChecks.Q1.reasons.join(","));
  assert.equal(e.views.length, 0);
  const edited = structuredClone(editorial);
  edited.questions[0].text = `${edited.questions[0].text} `;
  const t2 = trusted(edited);
  const e2 = evaluateDemo(t2, reviewed(t));
  assert.ok(e2.receiptChecks.Q1.reasons.includes(p.expectEditReason), e2.receiptChecks.Q1.reasons.join(","));
  assert.equal(e2.views.length, 0);
});

test("D2-V1A Q04 a language mismatch withholds the questions", () => {
  const p = caseOf("Q04").pure as Record<string, string>;
  const t = trusted();
  const e = evaluateDemo(t, withReceipt(reviewed(t), "Q2", (r) => rehash({ ...r, [p.tamperReceiptField]: p.tamperValue })));
  assert.ok(e.receiptChecks.Q2.reasons.includes(p.expectReason));
  assert.equal(e.views.length, 0);
  const en = structuredClone(editorial);
  en.language = p.fixtureLanguage;
  const e2 = evaluateDemo(trusted(en), initialDemoState());
  assert.ok(e2.gate.reasons.includes(p.expectGateReason), e2.gate.reasons.join(","));
  assert.equal(e2.views.length, 0);
});

test("D2-V1A Q05 a receipt carrying a model-owned approval field is rejected by shape", () => {
  const p = caseOf("Q05").pure as Record<string, string>;
  const t = trusted();
  const e = evaluateDemo(t, withReceipt(reviewed(t), "Q1", (r) => rehash({ ...r, [p.receiptExtraKey]: true })));
  assert.ok(e.receiptChecks.Q1.reasons.includes(p.expectReason));
  assert.equal(e.views.length, 0);
});

test("D2-V1A E04 a missing source witness withholds the questions and refuses review", () => {
  const p = caseOf("E04").pure as Record<string, string>;
  const spec = readJson("tests/fixtures/b5_2/arc-preview.json") as Record<string, any>;
  spec.graph.nodes[1].params.rows.splice(1, 1);
  const t = trusted(editorial, JSON.stringify(spec, null, 2) + "\n");
  const s0 = initialDemoState();
  const e = evaluateDemo(t, s0);
  assert.equal(e.b5.output.kind, "DEMO_PREVIEW");
  assert.ok(e.gate.reasons.includes(p.expectGateReason), e.gate.reasons.join(","));
  const r = demoAction(t, s0, { action: "DEMO_MARK_REVIEWED", draftsDigest: e.draftsDigest });
  assert.equal(r.status, 409);
  assert.equal(evaluateDemo(t, r.state).views.length, 0);
});

test("D2-V1A demo-editorial source has no I/O, clock, randomness or dynamic code", () => {
  const dir = join(ROOT, "src", "demo-editorial");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 0);
  for (const f of files) {
    const t = readFileSync(join(dir, f), "utf8");
    for (const re of [/from "node:/, /\bfetch\(/, /\beval\(/, /new Function/, /\bimport\(/, /Date\.now/, /new Date/, /Math\.random/, /\bprocess\./, /\brequire\(/]) {
      assert.equal(re.test(t), false, `${f} matches ${re}`);
    }
  }
});
