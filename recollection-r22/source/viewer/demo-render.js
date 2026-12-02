// D2-V1A demo renderer and controller (ADR-0009). Browser ES module, also imported by the Node tests with a fake DOM.
// DOM writes use only createElement, textContent, appendChild/replaceChildren and setAttribute with fixed names whose
// values are fixed strings or allowlisted enums. A response is fully validated (and its digest checked) before any
// node is built. Question blocks come only from typed ReviewedDemoQuestionView objects; nothing else becomes a question.
import { canonicalJson, QUOTE_LABEL_KO, renderPreview, safeText } from "./render.js";

export const DEMO_API_VERSION = "d2-v1a-1";
const VERSIONS = { editorialPolicyVersion: "demo-editorial-0.1", receiptVersion: "demo-editorial-receipt-0.1", viewVersion: "reviewed-demo-question-view-0.1" };
export const EDITORIAL_BANNER = "DEMO_EDITORIAL_REVIEW · 실제 큐레이터 승인 아님";
export const ACK = "선택한 근거를 기록했습니다";
export const COMPLETION = "두 질문을 탐험했습니다";
const QUESTION_IDS = ["Q1", "Q2"];
const CHOICE_IDS = ["Q1-A", "Q1-B", "Q1-C", "Q2-A", "Q2-B", "Q2-C"];
// D2-V1B (ADR-0012): source references, cases and sources are declared per case; the client checks their shape only.
const SOURCE_REF = /^ref-[a-z0-9][a-z0-9-]{1,40}$/;
const CASE_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SOURCE_ID = /^src:[a-z0-9][a-z0-9._-]{2,63}$/;
const CLAIM_ID = /^clm:[a-z0-9][a-z0-9._-]{2,63}$/;
const SCENARIO_TOKEN = /^D2_[A-Z0-9_]{3,60}$/;
/** Who wrote the case's fixed editorial template. None of these is a runtime model generation or a human review. */
export const AUTHORSHIP = {
  SYSTEM_OWNER_EDITORIAL_FIXTURE: "시스템 소유자가 쓴 고정 편집 원고",
  DEVELOPER_SESSION_EDITORIAL_TEMPLATE: "개발 세션에서 코딩 에이전트가 쓴 고정 편집 템플릿 (런타임 모델 생성 아님, 사람 검토 없음)",
};
const STANCES = { RECORDED_VALUE: "원문 기록", INFERENCE: "추론", WITHHOLD_JUDGEMENT: "판단 보류" };
const REVIEW_STATES = ["PENDING", "CURRENT", "STALE", "WITHHELD", "BLOCKED"];
const KINDS = ["DEMO_PREVIEW", "NEEDS_REVIEW", "BLOCKED"];
const CHANGE_KINDS = ["NONE", "RESET", "REVIEW", "CHOICE", "SOURCE_FIELD", "NO_OP", "RIGHTS", "CASE"];
export const DEMO_STATUS = {
  LOADING: "불러오는 중… 이전 질문과 인용을 화면에서 지웠습니다.",
  PENDING: "질문 검토 대기: 데모 검토 전에는 방문자에게 질문을 보여 주지 않습니다.",
  CURRENT: "데모 검토됨: 두 질문을 보여 줍니다. 실제 큐레이터 승인은 아닙니다.",
  STALE: "검토 필요: 자료나 권리가 바뀌어 이전 데모 검토가 무효가 되었습니다. 질문을 지웠습니다.",
  WITHHELD: "검토 필요: 근거 인용이 확인되지 않아 질문을 보류합니다.",
  BLOCKED: "차단됨: 권리가 회수되어 인용과 질문을 모두 지웠습니다.",
  CLIENT_REJECTED: "표시 거부: 응답 검증에 실패해 아무것도 표시하지 않습니다.",
  CONFLICT: "요청 거부: 화면이 최신 상태가 아니었습니다. 최신 상태를 다시 불러옵니다.",
  ERROR: "오류: 요청을 처리하지 못했습니다. 아무것도 표시하지 않습니다.",
  INVALIDATED: "다시 확인 중: 다른 탭이나 다른 클라이언트에서 자료나 권리가 바뀌었을 수 있어 질문과 인용을 지우고 서버에 최신 상태를 묻습니다.",
  OFFLINE: "연결 끊김: 서버 알림 연결이 끊겨 질문과 인용을 지웠습니다. 다시 연결되면 서버에 최신 상태를 묻습니다.",
};
const BLOCK_KEYS = { notice: ["text"], step: ["text"], heading: ["text"], "source-quote": ["sourceLabel", "quote", "evidenceLabel"],
  "comparison-row": ["label", "leftSourceLabel", "rightSourceLabel", "left", "right", "evidenceLabel"] };
const TOP = ["apiVersion", "editorialPolicyVersion", "receiptVersion", "viewVersion", "stateVersion", "mode", "editorialMode", "demoOnly", "humanReviewed", "publishable",
  "historicalTruthVerified", "editorialBanner", "case", "cases", "review", "drafts", "draftsDigest", "receipts", "questions", "choices", "ack", "completion", "lastChange", "b5",
  "modelDraft", "sources", "before", "trace", "responseDigest"];
const RECEIPT_KEYS = ["receiptVersion", "mode", "reviewAction", "reviewId", "questionId", "exactTextSha256", "choiceSetSha256", "sourceRefsSha256", "sourceSnapshotSha256",
  "rightsSnapshotSha256", "specSha256", "adapterOutputDigest", "outputPolicyVersion", "editorialPolicyVersion", "language", "learningGoalDigest", "dependencyDigest",
  "createdForScenario", "demoOnly", "humanReviewed", "publishable", "historicalTruthVerified", "receiptDigest"];
const HEX = /^[0-9a-f]{64}$/;
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const FIELD = /^[a-z][A-Za-z0-9]{0,31}$/;
const SINK = /^\/[A-Za-z0-9_/]{1,120}$/;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const keys = (o, k) => isObj(o) && Object.keys(o).length === k.length && k.every((x) => Object.hasOwn(o, x));
const hexN = (v) => v === null || (typeof v === "string" && HEX.test(v));
const n = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000;
const arr = (v, max, f) => Array.isArray(v) && v.length <= max && v.every(f);
const ref = (r) => keys(r, ["sourceRefId", "label", "field", "quote", "quoteSha256"]) && typeof r.sourceRefId === "string" && SOURCE_REF.test(r.sourceRefId) && safeText(r.label)
  && FIELD.test(r.field) && safeText(r.quote) && HEX.test(r.quoteSha256);
const refId = (x) => typeof x === "string" && SOURCE_REF.test(x);
const option = (q) => (o) => keys(o, ["choiceId", "stance", "text"]) && CHOICE_IDS.includes(o.choiceId) && o.choiceId.startsWith(q) && Object.hasOwn(STANCES, o.stance) && safeText(o.text);
const caseOk = (c) => keys(c, ["caseId", "title", "intro", "authorship", "createdForScenario", "changeTarget", "rightsTarget"]) && typeof c.caseId === "string" && CASE_ID.test(c.caseId)
  && safeText(c.title) && safeText(c.intro) && Object.hasOwn(AUTHORSHIP, c.authorship) && typeof c.createdForScenario === "string" && SCENARIO_TOKEN.test(c.createdForScenario)
  && keys(c.changeTarget, ["sourceLabel", "field"]) && safeText(c.changeTarget.sourceLabel) && FIELD.test(c.changeTarget.field)
  && keys(c.rightsTarget, ["sourceLabel"]) && safeText(c.rightsTarget.sourceLabel);
const locator = (l) => keys(l, ["claimId", "start", "end"]) && typeof l.claimId === "string" && CLAIM_ID.test(l.claimId) && n(l.start) && n(l.end);
const fieldOk = (f) => keys(f, ["field", "rights", "locators"]) && FIELD.test(f.field) && CODE.test(f.rights) && arr(f.locators, 8, locator);

/** Full check of a DemoView. Nothing is rendered unless this returns ok. */
export function validateDemoView(v) {
  const bad = (reason) => ({ ok: false, reason });
  if (!keys(v, TOP)) return bad("TOP");
  if (v.apiVersion !== DEMO_API_VERSION || Object.entries(VERSIONS).some(([k, x]) => v[k] !== x) || !n(v.stateVersion)) return bad("VERSION");
  if (v.mode !== "DEMO_SIMULATION" || v.editorialMode !== "DEMO_EDITORIAL_REVIEW" || v.demoOnly !== true || v.humanReviewed !== false || v.publishable !== false
    || v.historicalTruthVerified !== false || v.editorialBanner !== EDITORIAL_BANNER) return bad("FLAGS");
  if (!caseOk(v.case)) return bad("CASE");
  if (!arr(v.cases, 8, (c) => keys(c, ["caseId", "title", "active", "rightsHeld"]) && typeof c.caseId === "string" && CASE_ID.test(c.caseId) && safeText(c.title)
    && typeof c.active === "boolean" && typeof c.rightsHeld === "boolean") || v.cases.filter((c) => c.active).length !== 1
    || v.cases.find((c) => c.active).caseId !== v.case.caseId || new Set(v.cases.map((c) => c.caseId)).size !== v.cases.length) return bad("CASES");
  const r = v.review;
  if (!keys(r, ["status", "reviewId", "receiptChecks", "gateReasons"]) || !REVIEW_STATES.includes(r.status) || !(r.reviewId === null || /^demo-review-\d{1,6}$/.test(r.reviewId))) return bad("REVIEW");
  if (!isObj(r.receiptChecks) || !Object.entries(r.receiptChecks).every(([q, c]) => QUESTION_IDS.includes(q) && keys(c, ["ok", "reasons"]) && typeof c.ok === "boolean"
    && arr(c.reasons, 20, (x) => CODE.test(x))) || !arr(r.gateReasons, 20, (x) => CODE.test(x))) return bad("REVIEW_CHECKS");
  if (!arr(v.drafts, 2, (d) => keys(d, ["questionId", "language", "text", "options", "sourceRefs", "textSha256", "choiceSetSha256", "sourceRefsSha256"])
    && QUESTION_IDS.includes(d.questionId) && d.language === "ko" && safeText(d.text) && arr(d.options, 3, option(d.questionId)) && arr(d.sourceRefs, 2, ref)
    && HEX.test(d.textSha256) && HEX.test(d.choiceSetSha256) && HEX.test(d.sourceRefsSha256)) || !hexN(v.draftsDigest)) return bad("DRAFTS");
  if (!arr(v.receipts, 2, (x) => keys(x, RECEIPT_KEYS) && x.mode === "DEMO_SIMULATION" && x.demoOnly === true && x.humanReviewed === false && x.publishable === false
    && x.historicalTruthVerified === false && QUESTION_IDS.includes(x.questionId)
    && RECEIPT_KEYS.filter((k) => !["demoOnly", "humanReviewed", "publishable", "historicalTruthVerified"].includes(k)).every((k) => typeof x[k] === "string" && (HEX.test(x[k]) || TOKEN.test(x[k]))))) return bad("RECEIPTS");
  if (!(v.questions.length === 0 || v.questions.length === 2) || !arr(v.questions, 2, (q) => keys(q, ["kind", "viewVersion", "questionId", "trustedEditorialText", "language", "options", "sourceRefs", "receiptDigest", "demoOnly", "policyVersion"])
    && q.kind === "DEMO_REVIEWED_QUESTION" && q.viewVersion === VERSIONS.viewVersion && QUESTION_IDS.includes(q.questionId) && safeText(q.trustedEditorialText) && q.language === "ko"
    && arr(q.options, 3, option(q.questionId)) && q.options.length === 3 && arr(q.sourceRefs, 2, ref) && q.sourceRefs.length >= 1 && HEX.test(q.receiptDigest) && q.demoOnly === true
    && q.policyVersion === VERSIONS.editorialPolicyVersion)) return bad("QUESTIONS");
  if (!arr(v.choices, 2, (c) => keys(c, ["eventId", "questionId", "choiceId", "sourceRefId", "fieldDigest", "receiptDigest"]) && /^ev-\d{1,6}$/.test(c.eventId)
    && QUESTION_IDS.includes(c.questionId) && CHOICE_IDS.includes(c.choiceId) && refId(c.sourceRefId) && HEX.test(c.fieldDigest) && HEX.test(c.receiptDigest))) return bad("CHOICES");
  if (!(v.ack === null || v.ack === ACK) || !(v.completion === null || v.completion === COMPLETION)) return bad("COPY");
  if (!keys(v.lastChange, ["kind", "contentChanged"]) || !CHANGE_KINDS.includes(v.lastChange.kind) || typeof v.lastChange.contentChanged !== "boolean") return bad("CHANGE");
  const b = v.b5;
  if (!keys(b, ["kind", "blocks", "codes", "pendingSinks", "outputDigest", "sourceDigest", "snapshotSha256", "registerSha256", "specSha256", "b2Verdict", "b4RecordSha256", "guardFailures"])
    || !KINDS.includes(b.kind) || !arr(b.codes, 64, (x) => CODE.test(x)) || !arr(b.pendingSinks, 64, (x) => typeof x === "string" && SINK.test(x)) || !HEX.test(b.outputDigest)
    || ![b.sourceDigest, b.snapshotSha256, b.registerSha256, b.specSha256].every(hexN) || !CODE.test(b.b2Verdict) || !HEX.test(b.b4RecordSha256) || !arr(b.guardFailures, 64, (x) => CODE.test(x))) return bad("B5");
  if ((b.kind !== "DEMO_PREVIEW" && b.blocks.length !== 0) || !arr(b.blocks, 64, (x) => keys(x, ["kind", "display", "evidence", "digest"]) && Object.hasOwn(BLOCK_KEYS, x.kind)
    && keys(x.display, BLOCK_KEYS[x.kind]) && BLOCK_KEYS[x.kind].every((k) => safeText(x.display[k]))
    && ((x.kind === "source-quote" || x.kind === "comparison-row") ? x.evidence === "SOURCE_QUOTE_PRESENT" : x.evidence === null) && HEX.test(x.digest))) return bad("B5_BLOCKS");
  if (!keys(v.modelDraft, ["kind", "blocks", "pending"]) || !KINDS.includes(v.modelDraft.kind) || !n(v.modelDraft.blocks) || !n(v.modelDraft.pending)) return bad("MODEL_DRAFT");
  if (!arr(v.sources, 4, (s) => keys(s, ["sourceId", "label", "recordType", "statusField", "statusValue", "assetSha256", "rights", "rightsLog", "fields"])
    && typeof s.sourceId === "string" && SOURCE_ID.test(s.sourceId) && safeText(s.label)
    && (s.recordType === null || safeText(s.recordType)) && FIELD.test(s.statusField) && (s.statusValue === null || safeText(s.statusValue)) && HEX.test(s.assetSha256)
    && CODE.test(s.rights) && arr(s.rightsLog, 16, (x) => CODE.test(x)) && arr(s.fields, 32, fieldOk)) || v.sources.length < 1) return bad("SOURCES");
  if (!keys(v.before, ["snapshotSha256", "sourceDigest", "b5OutputDigest"]) || !Object.values(v.before).every(hexN)) return bad("BEFORE");
  if (!arr(v.trace, 2, (t) => keys(t, ["questionId", "sourceRefIds", "exactTextSha256", "reviewId", "receiptStatus", "choiceId", "selectedSourceRefId", "fieldDigest"])
    && QUESTION_IDS.includes(t.questionId) && arr(t.sourceRefIds, 2, refId) && HEX.test(t.exactTextSha256) && typeof t.reviewId === "string"
    && t.receiptStatus === "CURRENT" && (t.choiceId === null || CHOICE_IDS.includes(t.choiceId)) && (t.selectedSourceRefId === null || refId(t.selectedSourceRefId))
    && hexN(t.fieldDigest))) return bad("TRACE");
  if (!HEX.test(v.responseDigest)) return bad("DIGEST");
  return { ok: true };
}

const el = (doc, tag, cls, text) => {
  const x = doc.createElement(tag);
  if (cls !== undefined) x.setAttribute("class", cls);
  if (text !== undefined) x.textContent = text;
  return x;
};
const listen = (x, type, f) => {
  if (typeof x.addEventListener === "function") x.addEventListener(type, f);
};
const short = (h) => (h === null ? "없음" : `${h.slice(0, 12)}…`);
const pairs = (doc, rows) => {
  const dl = el(doc, "dl", "pairs");
  for (const [k, val, cls] of rows) {
    dl.appendChild(el(doc, "dt", undefined, k));
    dl.appendChild(el(doc, "dd", cls, val));
  }
  return dl;
};
const button = (doc, label, key, f, disabled = false) => {
  const b = el(doc, "button", "action", label);
  b.setAttribute("type", "button");
  b.setAttribute("data-focus-key", key);
  if (disabled) b.setAttribute("disabled", "disabled");
  listen(b, "click", f);
  return b;
};

function renderIntake(doc, region, v, h) {
  // D2-V1B (ADR-0012): the case header and the case selector. Titles are trusted catalog copy; switching is an editor
  // action like any other, so it clears the screen first and the server answers with the selected case's own state.
  const head = el(doc, "div", "case-head");
  head.appendChild(el(doc, "h3", undefined, v.case.title));
  head.appendChild(el(doc, "p", "small", v.case.intro));
  const pick = el(doc, "div", "case-pick");
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "사례 고르기");
  for (const c of v.cases) {
    pick.appendChild(button(doc, c.active ? `현재 사례: ${c.title}` : `이 사례로 전환: ${c.title}${c.rightsHeld ? " (권리 보류 중)" : ""}`, `case-${c.caseId}`,
      () => h.act({ action: "SELECT_CASE", caseId: c.caseId }), c.active));
  }
  head.appendChild(pick);
  const nodes = [head, ...v.sources.map((s) => {
    const card = el(doc, "article", "card");
    card.appendChild(el(doc, "h3", undefined, s.label));
    card.appendChild(el(doc, "p", "badge", "FICTIONAL SYNTHETIC · 실제 소장품 아님"));
    const hidden = "표시 안 함 (권리 확인 필요)";
    card.appendChild(pairs(doc, [["기록 유형", s.recordType ?? hidden], [s.statusField, s.statusValue ?? hidden], ["자산 SHA-256", s.assetSha256, "digest"],
      ["현재 권리", s.rights], ["권리 이력", s.rightsLog.join(" → ")]]));
    const ul = el(doc, "ul", "field-list");
    ul.setAttribute("aria-label", `${s.label} 필드와 근거 위치`);
    for (const f of s.fields) {
      const at = f.locators.map((l) => `${l.claimId} [${l.start}–${l.end}]`).join(", ");
      ul.appendChild(el(doc, "li", undefined, `${f.field} · 텍스트 권리 ${f.rights}${at === "" ? "" : ` · 근거 위치 ${at}`}`));
    }
    card.appendChild(el(doc, "p", "small", "필드 · 텍스트 권리 분류 · 경험 spec이 인용하는 위치 (값은 위 표에서만, 권리가 허용할 때만 표시)"));
    card.appendChild(ul);
    return card;
  })];
  nodes.push(pairs(doc, [["B5.2 결과", v.b5.kind], ["출처 다이제스트 (B5.2)", v.b5.sourceDigest ?? "없음", "digest"], ["원문 인용 표시", QUOTE_LABEL_KO]]));
  region.replaceChildren(...nodes);
}

function renderEditorial(doc, region, v, h) {
  const nodes = [el(doc, "p", "banner", EDITORIAL_BANNER),
    el(doc, "p", "small", "아래 질문 두 개는 이 사례의 고정 편집 원고입니다. 검토되지 않은 초안 spec의 질문은 B5.2가 계속 막습니다."),
    pairs(doc, [["편집 원고 출처", `${AUTHORSHIP[v.case.authorship]} · ${v.case.authorship}`], ["영수증 시나리오", v.case.createdForScenario],
      ["비검토 초안 spec의 질문 (B5.2)", `${v.modelDraft.kind} · 표시 블록 ${v.modelDraft.blocks}개 · 보류 위치 ${v.modelDraft.pending}개`], ["데모 검토 상태", v.review.status],
      ["검토 ID", v.review.reviewId ?? "없음"], ["보류 이유 코드", v.review.gateReasons.join(", ") || "없음"]])];
  if (v.drafts.length === 0) nodes.push(el(doc, "p", "state state-blocked", "원고를 표시하지 않습니다: 권리가 확인되지 않았습니다."));
  for (const d of v.drafts) {
    const box = el(doc, "article", "draft");
    box.appendChild(el(doc, "h3", undefined, `${d.questionId} 원고`));
    box.appendChild(el(doc, "p", "q-text", d.text));
    const ol = el(doc, "ol", "draft-options");
    for (const o of d.options) ol.appendChild(el(doc, "li", undefined, `${STANCES[o.stance]} — ${o.text}`));
    box.appendChild(ol);
    box.appendChild(pairs(doc, [...d.sourceRefs.map((r) => [r.label, `현재 값 ${r.quote} · ${short(r.quoteSha256)}`]),
      ["문장 SHA-256", d.textSha256, "digest"], ["선택지 SHA-256", d.choiceSetSha256, "digest"]]));
    const c = v.review.receiptChecks[d.questionId];
    box.appendChild(el(doc, "p", c === undefined ? "small" : c.ok ? "ok-line" : "state-review", c === undefined ? "영수증 없음 (검토 전)"
      : c.ok ? "데모 영수증 유효" : `데모 영수증 무효: ${c.reasons.join(", ")}`));
    nodes.push(box);
  }
  nodes.push(button(doc, "두 질문 데모 검토 표시 (DEMO_MARK_REVIEWED)", "review",
    () => h.act({ action: "DEMO_MARK_REVIEWED", draftsDigest: v.draftsDigest }), v.drafts.length === 0 || v.draftsDigest === null));
  nodes.push(el(doc, "p", "small", "이 버튼은 데모용 자기 표시일 뿐입니다. 신원 확인, 서명, 승인, 게시가 아닙니다."));
  region.replaceChildren(...nodes);
}

function radios(doc, legend, name, items, checked) {
  const fs = el(doc, "fieldset", "choice-group");
  fs.appendChild(el(doc, "legend", undefined, legend));
  items.forEach((it, i) => {
    const row = el(doc, "div", "radio-row");
    const input = doc.createElement("input");
    const id = `${name}-${i}`;
    input.setAttribute("type", "radio");
    input.setAttribute("name", name);
    input.setAttribute("id", id);
    input.setAttribute("value", it.value);
    if (it.value === checked) input.setAttribute("checked", "checked");
    const label = el(doc, "label", undefined);
    label.setAttribute("for", id);
    label.appendChild(el(doc, "span", "radio-main", it.main));
    if (it.sub !== undefined) label.appendChild(el(doc, "span", "radio-sub", it.sub));
    row.appendChild(input);
    row.appendChild(label);
    fs.appendChild(row);
  });
  return fs;
}

function renderQuestions(doc, region, v, h) {
  if (v.questions.length === 0) {
    region.replaceChildren(el(doc, "p", v.review.status === "BLOCKED" ? "state state-blocked" : "state state-review",
      `질문 0개: ${DEMO_STATUS[v.review.status] ?? ""}`));
    return;
  }
  const nodes = [];
  for (const q of v.questions) {
    const c = v.choices.find((x) => x.questionId === q.questionId);
    const box = el(doc, "section", "question");
    box.setAttribute("data-q-block", q.questionId);
    box.appendChild(el(doc, "p", "badge", "DEMO_EDITORIAL_REVIEW · 데모 검토된 질문 (실제 승인 아님)"));
    box.appendChild(el(doc, "h3", "q-text", `${q.questionId}. ${q.trustedEditorialText}`));
    const ev = radios(doc, "1) 근거로 쓸 원문 인용을 고르세요", `${q.questionId}-evidence`,
      q.sourceRefs.map((r) => ({ value: r.sourceRefId, main: `${r.label}: ${r.quote}`, sub: QUOTE_LABEL_KO })), c?.sourceRefId);
    const op = radios(doc, "2) 생각에 가까운 선택지를 고르세요 (맞고 틀림 판정 없음)", `${q.questionId}-choice`,
      q.options.map((o) => ({ value: o.choiceId, main: o.text, sub: STANCES[o.stance] })), c?.choiceId);
    box.appendChild(ev);
    box.appendChild(op);
    box.appendChild(button(doc, `${q.questionId} 근거와 선택 기록`, `submit-${q.questionId}`, () => {
      const pick = (fs) => {
        const x = typeof fs.querySelector === "function" ? fs.querySelector("input:checked") : null;
        return x === null ? null : x.value;
      };
      const sourceRefId = pick(ev);
      const choiceId = pick(op);
      if (sourceRefId === null || choiceId === null) return h.notice("근거와 선택지를 하나씩 고르세요.");
      return h.act({ action: "VISITOR_SELECT_EVIDENCE", questionId: q.questionId, choiceId, sourceRefId, receiptDigest: q.receiptDigest });
    }));
    if (c !== undefined) box.appendChild(el(doc, "p", "ok-line", `${ACK}: ${c.choiceId} · 근거 ${q.sourceRefs.find((r) => r.sourceRefId === c.sourceRefId)?.label ?? ""}`));
    nodes.push(box);
  }
  if (v.ack !== null) nodes.push(el(doc, "p", "ack", v.ack));
  if (v.completion !== null) nodes.push(el(doc, "p", "completion", v.completion));
  region.replaceChildren(...nodes);
}

function renderTrace(doc, region, v) {
  if (v.trace.length === 0) {
    region.replaceChildren(el(doc, "p", "small", "추적 정보 없음: 현재 데모 검토된 질문이 없습니다."));
    return;
  }
  const labels = new Map(v.questions.flatMap((q) => q.sourceRefs.map((r) => [r.sourceRefId, r.label])));
  const label = (id) => labels.get(id) ?? id;
  region.replaceChildren(...v.trace.map((t) => {
    const ol = el(doc, "ol", "ribbon");
    for (const step of [`원천: ${t.sourceRefIds.map(label).join(", ")}`, `질문: ${t.questionId} · 문장 ${short(t.exactTextSha256)}`,
      `선택: ${t.choiceId ?? "아직 없음"}${t.selectedSourceRefId === null ? "" : ` · 근거 ${label(t.selectedSourceRefId)} ${short(t.fieldDigest)}`}`,
      `검토: ${t.reviewId} · ${t.receiptStatus} (DEMO)`]) ol.appendChild(el(doc, "li", undefined, step));
    return ol;
  }));
}

/** Evidence for S04. The change controls themselves are static in demo.html, so they survive any rejected response. */
function renderChange(doc, region, v) {
  const lc = v.lastChange;
  region.replaceChildren(pairs(doc, [
    ["사례", v.case.title], ["변경 대상 필드", `${v.case.changeTarget.sourceLabel} · ${v.case.changeTarget.field}`], ["권리 회수·복원 대상", v.case.rightsTarget.sourceLabel],
    ["마지막 변경", `${lc.kind}${lc.contentChanged ? " · 내용 바뀜" : " · 내용 그대로"}`],
    ["스냅샷 SHA-256 (기준)", v.before.snapshotSha256 ?? "없음", "digest"], ["스냅샷 SHA-256 (현재)", v.b5.snapshotSha256 ?? "없음", "digest"],
    ["출처 다이제스트 (기준)", v.before.sourceDigest ?? "없음", "digest"], ["출처 다이제스트 (현재)", v.b5.sourceDigest ?? "없음", "digest"],
    ["권리 대장 SHA-256 (현재)", v.b5.registerSha256 ?? "없음", "digest"], ["B5.2 결과", `${v.b5.kind} · ${v.b5.codes.join(", ") || "코드 없음"}`],
    ["데모 검토 상태", v.review.status], ["B5.2 출력 다이제스트", v.b5.outputDigest, "digest"],
  ]), el(doc, "p", "small", "권리를 복원해도 다시 데모 검토를 해야 질문이 돌아옵니다. 자동 승인이나 게시는 없습니다."));
}

/**
 * Controller. act() clears every dynamic region synchronously (except for a visitor choice), then posts; a response is
 * applied only if it belongs to the latest action (sequence + AbortController), passed validation, its digest matched
 * and it is not older than the newest state version this tab knows of. A 409 (stale state) is followed by one STATE
 * request.
 * F2 (ADR-0010): invalidate(version) is called when another tab announces a newer state version (or, with null, a change
 * it could not confirm) and clears the screen at once; revalidate() is called when the tab returns to the foreground.
 * Both ask again with a background STATE that never aborts or overtakes a pending action and does not repaint an
 * unchanged state. announce(version) reports every accepted version, and null when this tab's own change was sent but
 * its outcome could not be confirmed (network failure or a rejected answer).
 * B09 (ADR-0011): serverSignal(version) is called for each version on the server event stream (never for this tab's own
 * changes) and, like invalidate(), can only clear and ask again. offline() is called when that stream breaks: the screen
 * is cleared at once, no request is sent and no answer is painted until the next serverSignal(). shown() says whether a
 * view is on screen.
 */
export function createDemoController({ doc, regions, post, sha256Hex, onSettled, announce }) {
  let seq = 0;
  let inflight = null;
  let busy = 0;
  let shownVersion = null;
  let knownVersion = -1;
  let recheck = false;
  let staleRun = 0;
  let offline = false;
  const setStatus = (state, text) => {
    regions.status.textContent = text ?? DEMO_STATUS[state];
    regions.status.setAttribute("data-state", state);
  };
  const dynamic = ["intake", "editorial", "preview", "questions", "change", "trace"];
  const clearAll = () => {
    shownVersion = null;
    for (const k of dynamic) regions[k].replaceChildren();
  };
  const h = { act: (req) => act(req), notice: (text) => setStatus(regions.status.getAttribute("data-state") ?? "PENDING", text) };
  async function act(req, isRetry = false, isRefresh = false) {
    if (isRefresh && busy > 0) {
      recheck = true;
      return;
    }
    busy += 1;
    try {
      await step(req, isRetry, isRefresh);
    } finally {
      busy -= 1;
    }
    if (busy === 0 && recheck) {
      recheck = false;
      await act({ action: "STATE" }, false, true);
    }
  }
  async function step(req, isRetry, isRefresh) {
    seq += 1;
    const mine = seq;
    if (inflight !== null) inflight.abort();
    if (offline) {
      // B09: without the server event stream nothing is sent or shown until the stream is back.
      clearAll();
      setStatus("OFFLINE");
      onSettled?.("OFFLINE");
      return;
    }
    if (req.action !== "VISITOR_SELECT_EVIDENCE" && !isRefresh) {
      clearAll();
      setStatus("LOADING");
    }
    const changing = req.action !== "STATE";
    const ac = new AbortController();
    inflight = ac;
    let res;
    try {
      res = await post(req, ac.signal);
    } catch {
      if (mine === seq) {
        clearAll();
        setStatus("ERROR");
        onSettled?.("ERROR");
        if (changing) announce?.(null);
      }
      return;
    }
    if (mine !== seq) return;
    if (res.status === 409 && !isRetry) {
      clearAll();
      setStatus("CONFLICT");
      return act({ action: "STATE" }, true);
    }
    if (res.status !== 200) {
      clearAll();
      setStatus("ERROR");
      onSettled?.("ERROR");
      return;
    }
    const v = res.json;
    let ok = validateDemoView(v).ok;
    if (ok) {
      const { responseDigest, ...body } = v;
      let digest = null;
      try {
        digest = await sha256Hex(canonicalJson(body));
      } catch {
        digest = null;
      }
      if (mine !== seq) return;
      ok = digest === responseDigest;
    }
    if (!ok) {
      clearAll();
      setStatus("CLIENT_REJECTED");
      onSettled?.("CLIENT_REJECTED");
      if (changing) announce?.(null);
      return;
    }
    if (v.stateVersion < knownVersion) {
      // Computed before a change this tab already knows about (a late or reordered answer): never painted.
      clearAll();
      staleRun += 1;
      if (staleRun < 3) {
        setStatus("INVALIDATED");
        recheck = true;
      } else {
        setStatus("ERROR");
        onSettled?.("ERROR");
      }
      return;
    }
    staleRun = 0;
    knownVersion = v.stateVersion;
    announce?.(v.stateVersion);
    if (isRefresh && v.stateVersion === shownVersion) return;
    renderIntake(doc, regions.intake, v, h);
    renderEditorial(doc, regions.editorial, v, h);
    renderPreview(doc, regions.preview, { kind: v.b5.kind, blocks: v.b5.blocks, review: { codes: v.b5.codes } });
    renderQuestions(doc, regions.questions, v, h);
    renderTrace(doc, regions.trace, v);
    renderChange(doc, regions.change, v);
    shownVersion = v.stateVersion;
    setStatus(v.review.status);
    onSettled?.(v.review.status, v);
  }
  /** Another tab announced `version` (or null: a change it could not confirm). Clears at once, then asks again. */
  function invalidate(version) {
    if (offline) {
      if (version !== null && Number.isSafeInteger(version) && version > knownVersion) knownVersion = version;
      return Promise.resolve();
    }
    if (version !== null) {
      if (!Number.isSafeInteger(version) || version < 0 || version <= knownVersion) return Promise.resolve();
      knownVersion = version;
    }
    clearAll();
    setStatus("INVALIDATED");
    if (busy > 0) {
      recheck = true;
      return Promise.resolve();
    }
    return act({ action: "STATE" }, false, true);
  }
  /** The tab is back in the foreground: ask again without clearing; only a changed state repaints. */
  function revalidate() {
    if (offline) return Promise.resolve();
    if (busy > 0) {
      recheck = true;
      return Promise.resolve();
    }
    return act({ action: "STATE" }, false, true);
  }
  /**
   * B09: the server event stream announced `version`. A signal only: it may clear the screen and make this tab ask again;
   * it never fills it. Back from offline: ask again. Newer: as invalidate(). Older: another server run, so start over.
   */
  function serverSignal(version) {
    if (!Number.isSafeInteger(version) || version < 0) return Promise.resolve();
    if (offline) {
      offline = false;
      if (version > knownVersion) knownVersion = version;
      clearAll();
      setStatus("INVALIDATED");
      return act({ action: "STATE" }, false, true);
    }
    if (version === knownVersion) return Promise.resolve();
    if (version < knownVersion) return invalidate(null);
    if (shownVersion === null && busy > 0) {
      // Nothing on screen and an answer on its way: raise the fence; that answer is painted only if it is not older.
      knownVersion = version;
      return Promise.resolve();
    }
    return invalidate(version);
  }
  /** B09: the server event stream broke. Clear now, drop every pending answer, show nothing until it is back. */
  function goOffline() {
    if (offline) return;
    offline = true;
    seq += 1;
    if (inflight !== null) inflight.abort();
    clearAll();
    setStatus("OFFLINE");
    onSettled?.("OFFLINE");
  }
  return { act, invalidate, revalidate, serverSignal, offline: goOffline, shown: () => shownVersion !== null, current: () => seq };
}
