// D2-V1A supplementary adversarial tests (not part of the 24 frozen cases), added after the first mutation check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { demoAction, demoView, evaluateDemo, initialDemoState, loadDemoTrusted } from "../../src/demo-editorial/demo.ts";
import type { DemoState } from "../../src/demo-editorial/demo.ts";
import { loadTrusted } from "../../tools/local-viewer/server.ts";
import { createDemoController } from "../../viewer/demo-render.js";
import { FakeDocument } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { readJson } from "../helpers/fixtures.ts";

const t = loadDemoTrusted(loadTrusted(), readJson("viewer/demo-editorial.json") as Record<string, unknown>);
const ok = (s: DemoState, req: Record<string, unknown>): DemoState => {
  const r = demoAction(t, s, req);
  assert.equal(r.status, 200, `${String(req.action)} ${r.error}`);
  return r.state;
};
const review = (s: DemoState) => ok(s, { action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, s).draftsDigest });

test("D2-V1A+ review while rights are revoked is refused for that reason, not by accident", () => {
  const s = ok(review(initialDemoState()), { action: "REVOKE_RIGHTS" });
  const r = demoAction(t, s, { action: "DEMO_MARK_REVIEWED", draftsDigest: "0".repeat(64) });
  assert.equal(r.status, 409);
  assert.equal(r.error, "REVIEW_REFUSED_RIGHTS_REVOKED");
});

test("D2-V1A+ a choice replayed with the receipt of an earlier review is refused after a re-review", () => {
  const s1 = review(initialDemoState());
  const old = evaluateDemo(t, s1).views.find((v) => v.questionId === "Q2");
  assert.ok(old);
  const s2 = review(ok(ok(s1, { action: "SET_LEDGER_IN_SERVICE" }), { action: "STATE" }));
  assert.equal(evaluateDemo(t, s2).views.length, 2);
  const r = demoAction(t, s2, { action: "VISITOR_SELECT_EVIDENCE", questionId: "Q2", choiceId: "Q2-A", sourceRefId: "ref-arc02-service", receiptDigest: old.receiptDigest });
  assert.equal(r.status, 409);
  assert.equal(r.error, "STALE_RECEIPT");
  assert.equal(r.state.choices.length, 0);
});

const count = (n: FakeNode, attr: string) => n.all().filter((x) => x.getAttribute(attr) !== null).length;
function harness(rewrite: (v: Record<string, any>, req: Record<string, unknown>) => Record<string, any> = (v) => v) {
  const doc = new FakeDocument();
  const regions: Record<string, FakeNode> = Object.fromEntries(["status", "intake", "editorial", "preview", "questions", "change", "trace"].map((k) => [k, doc.createElement("div")]));
  let state = initialDemoState();
  const queue: (() => void)[] = [];
  let hold = false;
  const post = (req: Record<string, unknown>) => new Promise<{ status: number; json: unknown }>((done) => {
    const r = demoAction(t, state, req);
    state = r.state;
    const json = r.status === 200 ? rewrite(JSON.parse(JSON.stringify(demoView(t, state, r.ack))), req) : { error: r.error };
    const go = () => done({ status: r.status, json });
    if (hold) queue.push(go);
    else queueMicrotask(go);
  });
  const sha256Hex = async (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
  return { regions, ctl: createDemoController({ doc, regions, post, sha256Hex }), queue, setHold: (h: boolean) => { hold = h; }, state: () => state };
}

test("D2-V1A+ a late invalid response cannot overwrite a newer BLOCKED state", async () => {
  // The STATE answer fails validation (wrong apiVersion); it arrives after the newer REVOKE_RIGHTS answer.
  const h = harness((v, req) => (req.action === "STATE" ? { ...v, apiVersion: "d2-v1a-0" } : v));
  await h.ctl.act({ action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, h.state()).draftsDigest });
  h.setHold(true);
  const first = h.ctl.act({ action: "STATE" });
  const second = h.ctl.act({ action: "REVOKE_RIGHTS" });
  h.queue[1]();
  await second;
  h.queue[0]();
  await first;
  assert.equal(h.regions.status.getAttribute("data-state"), "BLOCKED");
  assert.equal(count(h.regions.questions, "data-q-block"), 0);
});

test("D2-V1A+ a response whose digest does not match is refused even when its content is valid", async () => {
  const h = harness((v) => ({ ...v, responseDigest: "2".repeat(64) }));
  await h.ctl.act({ action: "STATE" });
  assert.equal(h.regions.status.getAttribute("data-state"), "CLIENT_REJECTED");
  assert.equal(count(h.regions.preview, "data-b5-block"), 0);
});
