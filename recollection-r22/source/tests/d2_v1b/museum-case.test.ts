// D2-V1B: the fictional EXH-11 / ACC-24 museum case runs through the same /demo server, B1-B5.2 chain, demo review
// receipts, rights hold and event stream as the ARC case (ADR-0012). HTTP level, against the real loopback server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { preview, tokenOf } from "../helpers/d2_v0-http.ts";
import { ACC_TEXT, ACC_VALUES, ARC, client, DRAFT_STRINGS, excludes, EXH_TEXT, FORBIDDEN, MUSEUM, stream } from "../helpers/d2_v1b.ts";
import { V1A } from "../helpers/d2_v1a-steps.ts";

let v: Viewer;
let c: ReturnType<typeof client>;
let token: string;
before(async () => {
  v = await startViewer();
  token = await tokenOf(v.port);
  c = client(v.port, token);
});
after(async () => {
  await v.close();
});

/** Select the museum case and reset it to its original source and rights state. */
async function museum(): Promise<Record<string, any>> {
  await c.demo("SELECT_CASE", { caseId: MUSEUM });
  return c.demo("RESET");
}
const scenario = (id: string) => preview(v.port, token, JSON.stringify({ scenarioId: id }));

test("D2-V1B S01 the editor can select the museum case and sees both records, their fields, locators and rights", async () => {
  const j = await museum();
  assert.equal(j.case.caseId, MUSEUM);
  assert.equal(j.case.createdForScenario, "D2_V1B_EXHIBITION_ACCESSION");
  assert.equal(j.case.authorship, "DEVELOPER_SESSION_EDITORIAL_TEMPLATE");
  assert.deepEqual(j.cases.map((x: any) => [x.caseId, x.active]), [[ARC, false], [MUSEUM, true]]);
  assert.deepEqual(j.sources.map((s: any) => s.label), ["EXH-11 (fictional exhibition plan)", "ACC-24 (fictional accession register)"]);
  assert.deepEqual(j.sources.map((s: any) => s.sourceId), ["src:exh-11", "src:acc-24"]);
  assert.deepEqual(j.sources.map((s: any) => [s.recordType, s.statusField, s.statusValue, s.rights]),
    [["EXHIBITION_PLAN", "exhibitionStatus", "PROPOSED", "DEMO_OWNED"], ["ACCESSION_REGISTER", "accessionStatus", "ACCESSIONED", "DEMO_OWNED"]]);
  const exh = j.sources[0].fields;
  assert.deepEqual(exh.map((f: any) => f.field), ["documentType", "documentDate", "title", "exhibitionStatus", "objectReference", "evidenceText", "notes"]);
  assert.ok(exh.every((f: any) => f.rights === "DEMO_OWNED"));
  assert.deepEqual(exh.find((f: any) => f.field === "exhibitionStatus").locators, [{ claimId: "clm:exh11-status", start: 0, end: 8 }]);
  assert.deepEqual(j.sources[1].fields.find((f: any) => f.field === "accessionStatus").locators, [{ claimId: "clm:acc24-status", start: 0, end: 11 }]);
  assert.equal(j.b5.kind, "DEMO_PREVIEW");
  assert.equal(j.b5.blocks.length, 11);
  assert.equal(j.review.status, "PENDING");
  assert.equal(j.questions.length, 0, "no question before a demo review");
  assert.equal(j.drafts.length, 2);
  assert.deepEqual(j.case.changeTarget, { sourceLabel: "ACC-24 (fictional accession register)", field: "accessionStatus" });
  assert.deepEqual(j.case.rightsTarget, { sourceLabel: "ACC-24 (fictional accession register)" });
  assert.deepEqual(excludes("museum state", JSON.stringify(j), [...DRAFT_STRINGS, ...FORBIDDEN]), []);
});

test("D2-V1B S01 malformed or unknown case selections fail closed with 400 and change nothing", async () => {
  const before0 = await museum();
  for (const body of [{ action: "SELECT_CASE", caseId: "exh-acc-unknown" }, { action: "SELECT_CASE" }, { action: "SELECT_CASE", caseId: 7 },
    { action: "SELECT_CASE", caseId: MUSEUM, approved: true }, { action: "SELECT_CASE", caseId: "../demo-cases" }, { action: "SELECT_CASE", caseId: "__proto__" }]) {
    const r = await c.post(body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  const after0 = await c.demo("STATE");
  assert.equal(after0.case.caseId, MUSEUM);
  assert.equal(after0.stateVersion, before0.stateVersion, "rejected selections do not move the state");
});

test("D2-V1B S02 a demo review binds two evidence-linked questions with explicit dependencies and provenance", async () => {
  await museum();
  const j = await c.review();
  assert.equal(j.review.status, "CURRENT");
  assert.equal(j.questions.length, 2);
  assert.equal(j.receipts.length, 2);
  const [q1, q2] = j.questions;
  assert.equal(q1.trustedEditorialText, "전시 계획서(EXH-11)에 적힌 전시 상태만으로 1932년 전시가 실제로 열렸다고 결론지을 수 있나요?");
  assert.deepEqual(q1.sourceRefs.map((r: any) => [r.sourceRefId, r.field, r.quote]), [["ref-exh11-status", "exhibitionStatus", "PROPOSED"], ["ref-acc24-status", "accessionStatus", "ACCESSIONED"]]);
  assert.deepEqual(q1.options.map((o: any) => o.stance), ["RECORDED_VALUE", "INFERENCE", "WITHHOLD_JUDGEMENT"]);
  assert.equal(q1.options[0].text, "원문 기록: 계획서의 exhibitionStatus 값은 PROPOSED이다");
  assert.equal(q2.options[0].text, "원문 기록: 입수 등록부의 accessionStatus 값은 ACCESSIONED이다");
  for (const r of j.receipts) {
    assert.equal(r.createdForScenario, "D2_V1B_EXHIBITION_ACCESSION");
    assert.equal(r.demoOnly, true);
    assert.equal(r.humanReviewed, false);
    assert.equal(r.publishable, false);
    assert.equal(r.historicalTruthVerified, false);
    assert.equal(r.sourceSnapshotSha256, "7abe14c867967364ccbae0c57c2ff24cacccc89eb6b2e3535b7e7e486fce77b1");
  }
  assert.notEqual(j.receipts[0].dependencyDigest, j.receipts[1].dependencyDigest, "Q1 and Q2 declare different dependencies");
  assert.deepEqual(j.modelDraft, { kind: "NEEDS_REVIEW", blocks: 0, pending: 6 }, "the untrusted draft spec stays blocked by B5.2");
  assert.deepEqual(excludes("reviewed museum state", JSON.stringify(j), [...DRAFT_STRINGS, ...FORBIDDEN]), []);
});

test("D2-V1B S03 the visitor answers both questions and gets only neutral, evidence-linked acknowledgements", async () => {
  await museum();
  const j = await c.review();
  const [r1, r2] = j.receipts;
  const a1 = await c.demo("VISITOR_SELECT_EVIDENCE", { questionId: "Q1", choiceId: "Q1-C", sourceRefId: "ref-exh11-status", receiptDigest: r1.receiptDigest });
  assert.equal(a1.ack, V1A.contract.systemCopy.ack);
  assert.equal(a1.completion, null);
  const a2 = await c.demo("VISITOR_SELECT_EVIDENCE", { questionId: "Q2", choiceId: "Q2-A", sourceRefId: "ref-acc24-status", receiptDigest: r2.receiptDigest });
  assert.equal(a2.completion, V1A.contract.systemCopy.completion);
  assert.deepEqual(a2.choices.map((x: any) => Object.keys(x).sort()), [V1A.contract.eventKeys.slice().sort(), V1A.contract.eventKeys.slice().sort()]);
  assert.deepEqual(a2.trace.map((t: any) => [t.questionId, t.choiceId, t.selectedSourceRefId]), [["Q1", "Q1-C", "ref-exh11-status"], ["Q2", "Q2-A", "ref-acc24-status"]]);
  assert.deepEqual(excludes("after choices", JSON.stringify(a2), FORBIDDEN), []);
  assert.equal((await c.post({ action: "VISITOR_SELECT_EVIDENCE", questionId: "Q2", choiceId: "Q1-A", sourceRefId: "ref-acc24-status", receiptDigest: r2.receiptDigest })).status, 400);
  assert.equal((await c.post({ action: "VISITOR_SELECT_EVIDENCE", questionId: "Q2", choiceId: "Q2-A", sourceRefId: "ref-arc02-service", receiptDigest: r2.receiptDigest })).status, 400,
    "a source reference of another case is unknown here");
});

test("D2-V1B S04 a material ACC-24 accession-status change invalidates both receipts; Q1 is conservatively blocked; re-review binds the new value", async () => {
  await museum();
  const reviewed = await c.review();
  const oldQ2 = reviewed.receipts[1].receiptDigest;
  await c.demo("VISITOR_SELECT_EVIDENCE", { questionId: "Q2", choiceId: "Q2-A", sourceRefId: "ref-acc24-status", receiptDigest: oldQ2 });
  const ch = await c.demo("SET_LEDGER_IN_SERVICE");
  assert.deepEqual(ch.lastChange, { kind: "SOURCE_FIELD", contentChanged: true });
  assert.equal(ch.review.status, "STALE");
  assert.equal(ch.questions.length, 0);
  assert.equal(ch.choices.length, 0, "recorded choices are cleared");
  assert.ok(ch.review.receiptChecks.Q2.reasons.includes("SOURCE_CHANGED"), ch.review.receiptChecks.Q2.reasons.join(","));
  assert.ok(ch.review.receiptChecks.Q1.reasons.includes("SOURCE_CHANGED"), "EXH-11-only Q1 is conservatively invalidated too (whole-experience closure)");
  assert.equal(ch.sources[1].statusValue, "LOAN_ONLY");
  assert.equal(ch.b5.kind, "BLOCKED", "the cited claim no longer matches the changed source");
  const replay = await c.post({ action: "VISITOR_SELECT_EVIDENCE", questionId: "Q2", choiceId: "Q2-A", sourceRefId: "ref-acc24-status", receiptDigest: oldQ2 });
  assert.equal(replay.status, 409);
  const again = await c.review();
  assert.equal(again.review.status, "CURRENT");
  assert.equal(again.questions[1].options[0].text, "원문 기록: 입수 등록부의 accessionStatus 값은 LOAN_ONLY이다");
  assert.equal(again.questions[0].options[0].text, "원문 기록: 계획서의 exhibitionStatus 값은 PROPOSED이다");
  assert.notEqual(again.receipts[1].receiptDigest, oldQ2);
  assert.notEqual(again.receipts[0].sourceSnapshotSha256, reviewed.receipts[0].sourceSnapshotSha256);
  const restored = await c.demo("SET_LEDGER_NOT_RECORDED");
  assert.equal(restored.sources[1].statusValue, "ACCESSIONED");
  assert.equal(restored.review.status, "STALE", "returning to the original value still needs a new review");
});

test("D2-V1B S04 ACC-24 rights revocation withholds every output path; restoration needs a fresh review", async () => {
  await museum();
  await c.review();
  const revoked = await c.demo("REVOKE_RIGHTS");
  assert.equal(revoked.review.status, "BLOCKED");
  assert.equal(revoked.b5.blocks.length, 0);
  assert.equal(revoked.questions.length, 0);
  assert.equal(revoked.drafts.length, 0);
  assert.equal(revoked.draftsDigest, null);
  assert.deepEqual(excludes("revoked /api/demo", JSON.stringify(revoked), [...ACC_TEXT, ...ACC_VALUES, ...EXH_TEXT]), []);
  const root = await c.page("/");
  assert.equal(root.status, 409, "GET / follows the rights hold");
  assert.ok(root.text.includes('data-state="RIGHTS_WITHHELD"'));
  assert.deepEqual(excludes("held /", root.text, [...ACC_TEXT, ...ACC_VALUES, "ARC-02", "ACC-24"]), []);
  const pv = await scenario("BASELINE_QUOTE");
  assert.equal(pv.status, 409);
  assert.equal((pv.json as any).error, "RIGHTS_WITHHELD");
  const shell = await c.page("/demo");
  assert.equal(shell.status, 200, "the editor keeps the restore and reset controls");
  assert.deepEqual(excludes("/demo shell", shell.text, [...ACC_TEXT, ...ACC_VALUES]), []);
  for (const a of ["REVOKE_RIGHTS", "RESTORE_RIGHTS", "RESET"]) assert.ok(shell.text.includes(`data-action="${a}"`), a);
  for (const action of ["STATE", "NO_OP_REWRITE", "SET_LEDGER_IN_SERVICE", "SET_LEDGER_NOT_RECORDED"]) {
    const r = await c.post({ action });
    assert.equal(r.status, 200, action);
    assert.deepEqual(excludes(action, r.text, [...ACC_TEXT, ...ACC_VALUES]), []);
  }
  assert.equal((await c.post({ action: "DEMO_MARK_REVIEWED", draftsDigest: "0".repeat(64) })).status, 409, "review refused while revoked");
  const back = await c.demo("RESTORE_RIGHTS");
  assert.equal(back.review.status, "STALE");
  assert.equal(back.questions.length, 0, "restoring rights does not reactivate the old approval");
  assert.equal(back.b5.kind, "NEEDS_REVIEW");
  assert.deepEqual(back.b5.codes, ["RIGHTS_RESTORED_PENDING_REVIEW"]);
  assert.ok(back.review.receiptChecks.Q1.reasons.includes("RIGHTS_CHANGED"));
  assert.equal((await c.page("/")).status, 409, "restored but not re-reviewed: still held");
  const re = await c.review();
  assert.equal(re.review.status, "CURRENT");
  assert.equal(re.questions.length, 2);
  assert.equal((await c.page("/")).status, 200);
});

test("D2-V1B case states are kept apart: switching never erases a revocation, and the hold covers every case", async () => {
  await c.demo("SELECT_CASE", { caseId: ARC });
  await c.demo("RESET");
  await museum();
  await c.demo("REVOKE_RIGHTS");
  const arc = await c.demo("SELECT_CASE", { caseId: ARC });
  assert.equal(arc.case.caseId, ARC);
  assert.equal(arc.b5.kind, "DEMO_PREVIEW", "the ARC case has its own source and rights state");
  assert.deepEqual(arc.cases.map((x: any) => [x.caseId, x.rightsHeld]), [[ARC, false], [MUSEUM, true]]);
  assert.deepEqual(excludes("ARC view", JSON.stringify(arc), [...ACC_TEXT, ...ACC_VALUES]), []);
  assert.equal((await c.page("/")).status, 409, "conservative: / stays held while any case holds a revocation");
  assert.equal((await scenario("BASELINE_QUOTE")).status, 409);
  const ex = await c.demo("SELECT_CASE", { caseId: MUSEUM });
  assert.equal(ex.review.status, "BLOCKED", "switching back shows the revocation still in force");
  assert.ok(ex.stateVersion > arc.stateVersion, "versions only grow across case switches");
  await c.demo("RESET");
  assert.equal((await c.page("/")).status, 200, "an explicit RESET of the held case ends the hold");
  await c.demo("SELECT_CASE", { caseId: ARC });
});

test("D2-V1B the ARC case is byte-identical after the generalisation (frozen D2-V1A digests)", async () => {
  await c.demo("SELECT_CASE", { caseId: ARC });
  await c.demo("RESET");
  const j = await c.review();
  assert.equal(j.case.caseId, ARC);
  assert.equal(j.b5.outputDigest, V1A.values.B5_V1);
  assert.equal(j.receipts[0].exactTextSha256, V1A.values.Q1_TEXT_SHA);
  assert.equal(j.receipts[1].choiceSetSha256, V1A.values.Q2_CHOICES_SHA_V1);
  assert.equal(j.receipts[0].createdForScenario, "D2_V1A_ARCHIVE_DETECTIVE");
  assert.equal(j.receipts[0].sourceSnapshotSha256, V1A.values.SNAP_V1);
  assert.equal(j.receipts[0].rightsSnapshotSha256, V1A.values.REG_V1);
  await c.demo("RESET");
});

test("D2-V1B B09 the event stream announces case switches and ACC-24 revocations made by another client", async () => {
  await museum();
  const s = await stream(v.port);
  try {
    assert.equal(s.status, 200);
    assert.ok(await s.next(1));
    const start = s.messages[0].stateVersion;
    const sw = await c.demo("SELECT_CASE", { caseId: ARC });
    assert.ok(await s.next(2), "a case switch is announced");
    assert.equal(s.messages[1].stateVersion, sw.stateVersion);
    await c.demo("SELECT_CASE", { caseId: MUSEUM });
    const rv = await c.demo("REVOKE_RIGHTS");
    assert.ok(await s.next(4), "the revocation is announced");
    assert.equal(s.messages[3].stateVersion, rv.stateVersion);
    assert.ok(rv.stateVersion > start);
    for (const m of s.messages) assert.deepEqual(Object.keys(m).sort(), ["kind", "stateVersion"], "a message carries no content");
  } finally {
    s.close();
    await c.demo("RESET");
  }
});
