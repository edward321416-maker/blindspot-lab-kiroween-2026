// R2.2 HOLD_RIGHTS regression (independent review 2026-11-23). Invariant: text of a record whose rights are withdrawn
// is never in the creator or visitor view, whatever the workflow state (NO_DRAFT, HOLD, NEEDS_REVIEW, CURRENT, STALE),
// and a restore never brings back an earlier review. TEST_SCRIPT provider only; no model call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalSha256 } from "../../src/contract/jcs.ts";
import type { SourceRecord } from "../../authoring/contract.ts";
import { generateDraft } from "../../authoring/generate.ts";
import { ScriptedProvider } from "../../authoring/provider.ts";
import { act, acceptDraft, evaluate, initialState, view } from "../../authoring/session.ts";
import type { AuthoringState } from "../../authoring/session.ts";
import { startAuthoringServer } from "../../authoring/server.ts";

const REC: SourceRecord[] = [
  { docId: "doc-a", label: "Sawmill ledger", title: "Riverside sawmill wage ledger, first week of May (fictional)",
    text: "A fictional ledger. Forty-two workers were paid on Saturday. The night shift on Wednesday was cancelled. No reason is written." },
  { docId: "doc-b", label: "Town bulletin", title: "Town bulletin, 9 May (fictional)",
    text: "A fictional bulletin. It says the sawmill closed for two days because of a flood. It gives no dates and no number of workers." },
];
const QA = "The night shift on Wednesday was cancelled.";
const QB = "the sawmill closed for two days because of a flood";
const opt = [{ stance: "RECORDED_VALUE", text: "The record says this.", evidenceIndex: 0 }, { stance: "INFERENCE", text: "It may be the same event.", evidenceIndex: null },
  { stance: "WITHHOLD_JUDGEMENT", text: "These records cannot decide it.", evidenceIndex: null }];
const Q1 = { text: "Do the cancelled night shift and the two-day closure describe the same event?", evidence: [{ docId: "doc-a", quote: QA }, { docId: "doc-b", quote: QB }], options: opt };
const Q2 = { text: "Which record gives the dates of the closure?", evidence: [{ docId: "doc-b", quote: "It gives no dates and no number of workers." }], options: opt };
const FAB = { text: "What did the mayor order?", evidence: [{ docId: "doc-b", quote: "The mayor ordered the sawmill to close." }], options: opt };
const ONLY_A = { text: "Why was the night shift cancelled?", evidence: [{ docId: "doc-a", quote: QA }], options: opt };
const GOOD = { questions: [Q1, Q2] };
const HOLD_TWO_SOURCES = { questions: [Q1, FAB] };       // FEWER_THAN_TWO_GROUNDED_QUESTIONS, cites doc-a and doc-b
const HOLD_ONE_SOURCE = { questions: [ONLY_A, FAB] };    // also EVIDENCE_DOES_NOT_COVER_BOTH_RECORDS

async function drafted(raw: unknown): Promise<AuthoringState> {
  const s0 = initialState(REC, "en");
  const g = await generateDraft(new ScriptedProvider([JSON.stringify(raw)]), s0.records, "en");
  assert.ok(g.ok);
  const r = acceptDraft(s0, g.draft, g.sourceSetSha256);
  assert.ok(r.ok);
  return r.state;
}
const must = (s: AuthoringState, req: Record<string, unknown>): AuthoringState => {
  const r = act(s, req);
  assert.ok(r.ok, r.ok ? "" : r.code);
  return r.state;
};
const review = (s: AuthoringState) => must(s, { action: "DEMO_MARK_REVIEWED", draftSha256: canonicalSha256(s.edited) });
/** Every string of a record that must not survive its withdrawal: title, whole text, each sentence, and every quote taken from it. */
const protectedOf = (docId: string, raw: { questions: { evidence: { docId: string; quote: string }[] }[] }): string[] => {
  const r = REC.find((x) => x.docId === docId) as SourceRecord;
  return [r.title, r.text, ...r.text.split(/(?<=\.)\s+/).filter((s) => s.length >= 8), ...raw.questions.flatMap((q) => q.evidence.filter((e) => e.docId === docId).map((e) => e.quote))];
};
const leaks = (v: unknown, list: string[]) => { const t = JSON.stringify(v); return list.filter((s) => t.includes(s)); };

test("R22A R01 HOLD then withdrawal: no text or quote of the withdrawn record in the view; BLOCKED with the hold reasons kept", async () => {
  for (const [raw, doc] of [[HOLD_TWO_SOURCES, "doc-a"], [HOLD_TWO_SOURCES, "doc-b"], [HOLD_ONE_SOURCE, "doc-a"]] as const) {
    const h = await drafted(raw);
    assert.equal(evaluate(h).status, "HOLD");
    const rv = must(h, { action: "REVOKE_RIGHTS", docId: doc });
    const v = view(rv) as any;
    assert.deepEqual(leaks(v, protectedOf(doc, raw)), [], `HOLD + revoke ${doc}`);
    assert.equal(v.status, "BLOCKED");
    assert.ok(v.reasons.includes("RIGHTS_REVOKED"));
    for (const why of h.draft?.holdReasons ?? []) assert.ok(v.reasons.includes(why), `hold reason ${why} is still explained`);
    assert.equal(v.draft.withheld, true);
    assert.deepEqual(v.draft.questions, []);
    assert.equal(v.visitor, null);
    assert.equal(act(rv, { action: "DEMO_MARK_REVIEWED", draftSha256: canonicalSha256(rv.edited) }).ok, false);
    // A restore returns to the hold: still not reviewable, still no visitor part.
    const rs = must(rv, { action: "RESTORE_RIGHTS", docId: doc });
    assert.equal(evaluate(rs).status, "HOLD");
    assert.equal((view(rs) as any).visitor, null);
    assert.equal(act(rs, { action: "DEMO_MARK_REVIEWED", draftSha256: canonicalSha256(rs.edited) }).ok, false);
  }
});

test("R22A R02 CURRENT then withdrawal: BLOCKED, receipts unusable, visitor part and old-receipt choices refused, nothing protected in the view", async () => {
  const c = review(await drafted(GOOD));
  assert.equal(evaluate(c).status, "CURRENT");
  const old = c.receipts[0].receiptDigest;
  for (const doc of ["doc-a", "doc-b"]) {
    const rv = must(c, { action: "REVOKE_RIGHTS", docId: doc });
    const v = view(rv) as any;
    assert.equal(v.status, "BLOCKED");
    assert.equal(v.visitor, null);
    assert.ok(Object.values(v.review.receiptChecks).every((x: any) => !x.ok));
    assert.deepEqual(leaks(v, protectedOf(doc, GOOD)), []);
    assert.equal(act(rv, { action: "VISITOR_SELECT", questionId: "Q1", choiceId: "Q1-A", evidenceId: "Q1-E1", receiptDigest: old }).ok, false);
  }
});

test("R22A R03 a restore never restores the earlier review; only a new review does", async () => {
  const c = review(await drafted(GOOD));
  const old = c.receipts.map((r) => r.receiptDigest);
  const rs = must(must(c, { action: "REVOKE_RIGHTS", docId: "doc-b" }), { action: "RESTORE_RIGHTS", docId: "doc-b" });
  const e = evaluate(rs);
  assert.equal(e.status, "STALE");
  assert.ok(e.reasons.includes("B5_RIGHTS_RESTORED_PENDING_REVIEW"));
  assert.equal((view(rs) as any).visitor, null);
  assert.equal(act(rs, { action: "VISITOR_SELECT", questionId: "Q1", choiceId: "Q1-A", evidenceId: "Q1-E1", receiptDigest: old[0] }).ok, false);
  const n = review(rs);
  assert.equal(evaluate(n).status, "CURRENT");
  assert.notEqual(n.receipts[0].reviewId, c.receipts[0].reviewId);
  assert.notDeepEqual(n.receipts.map((r) => r.receiptDigest), old);
});

test("R22A R04 a one-byte source change makes the review STALE", async () => {
  const c = review(await drafted(GOOD));
  const m = must(c, { action: "MUTATE_SOURCE", docId: "doc-b", text: REC[1].text.replace("workers.", "workers!") });
  const e = evaluate(m);
  assert.equal(e.status, "STALE");
  assert.ok(e.receiptChecks.Q1.reasons.includes("SOURCE_CHANGED"));
  assert.equal((view(m) as any).visitor, null);
});

test("R22A R05 a slow generation answered after a withdrawal is never applied, and its 409 view carries nothing protected", async () => {
  for (const raw of [GOOD, HOLD_TWO_SOURCES]) {
    const srv = await startAuthoringServer({ provider: new ScriptedProvider([JSON.stringify(raw)], 250) });
    const base = `http://127.0.0.1:${srv.port}`;
    const call = (path: string, body: unknown, h: Record<string, string> = {}) => fetch(base + path, { method: "POST",
      headers: { "content-type": "application/json", origin: base, ...h }, body: JSON.stringify(body) });
    try {
      const sid = (await (await call("/api/session", {})).json()).session as string;
      const H = { "x-authoring-session": sid };
      assert.equal((await call("/api/act", { action: "SET_RECORDS", records: REC.map((r) => ({ label: r.label, title: r.title, text: r.text })), language: "en" }, H)).status, 200);
      const gen = call("/api/generate", {}, H);
      await new Promise((r) => setTimeout(r, 60));
      const rv = await (await call("/api/act", { action: "REVOKE_RIGHTS", docId: "doc-a" }, H)).json();
      assert.deepEqual(leaks(rv.view, protectedOf("doc-a", raw)), []);
      const late = await gen;
      assert.equal(late.status, 409);
      const body = await late.json();
      assert.match(body.error, /STALE_GENERATION/);
      assert.equal(body.view.draft, null, "the late draft was not applied");
      assert.deepEqual(leaks(body.view, protectedOf("doc-a", raw)), []);
      const after = (await (await call("/api/act", { action: "STATE" }, H)).json()).view;
      assert.equal(after.draft, null);
      assert.equal(after.status, "NO_DRAFT");
    } finally {
      await srv.close();
    }
  }
});

test("R22A R06 unreviewed AI output (NEEDS_REVIEW or HOLD) never reaches the visitor part", async () => {
  for (const raw of [GOOD, HOLD_TWO_SOURCES, HOLD_ONE_SOURCE]) {
    const s = await drafted(raw);
    assert.notEqual(evaluate(s).status, "CURRENT");
    assert.equal((view(s) as any).visitor, null);
    assert.equal(act(s, { action: "VISITOR_SELECT", questionId: "Q1", choiceId: "Q1-A", evidenceId: "Q1-E1", receiptDigest: "x" }).ok, false);
  }
});
