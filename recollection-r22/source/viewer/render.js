// D2-V0 safe renderer (ADR-0008). Browser ES module, also imported by the Node tests with a fake document.
// DOM writes use only document.createElement, textContent, appendChild/replaceChildren and setAttribute with fixed
// attribute names and fixed values. Nothing is ever parsed as markup. A response is fully validated before any node
// is built, and nodes are inserted in one replaceChildren call after the whole view was built.

export const API_VERSION = "d2-v0-1";
export const POLICY_VERSION = "visitor-output-0.1";
export const ADAPTER_VERSION = "b5.2-1";
export const KINDS = ["DEMO_PREVIEW", "NEEDS_REVIEW", "BLOCKED"];
export const SCENARIOS = ["BASELINE_QUOTE", "WITH_UNREVIEWED_QUESTIONS", "DIRECT_FIELD_CHANGE", "UNREFERENCED_FIELD_CHANGE", "REVOKE_RIGHTS", "RESTORE_RIGHTS"];
export const SCENARIO_LABEL = {
  BASELINE_QUOTE: "기준: 원문 인용만",
  WITH_UNREVIEWED_QUESTIONS: "검토 안 된 질문 2개 포함",
  DIRECT_FIELD_CHANGE: "인용된 필드 변경 (ARC-02 serviceStatus)",
  UNREFERENCED_FIELD_CHANGE: "인용 안 된 필드 변경 (ARC-02 notes)",
  REVOKE_RIGHTS: "ARC-02 권리 회수",
  RESTORE_RIGHTS: "ARC-02 권리 복원",
};
export const QUOTE_LABEL_KO = "원문 인용 존재 · 주장 참 여부는 미검증";
export const STATUS_TEXT = {
  IDLE: "시나리오를 고르면 실제 B1→B5.2 결과를 불러옵니다.",
  LOADING: "불러오는 중… 이전 미리보기 블록을 지웠습니다.",
  DEMO_PREVIEW: "데모 미리보기: B5.2가 허용한 블록만 표시합니다. 게시되지 않습니다.",
  NEEDS_REVIEW: "검토 필요: 검토되지 않은 내용이 있어 미리보기 블록을 하나도 표시하지 않습니다.",
  BLOCKED: "차단됨: 이 상태에서는 미리보기 블록을 하나도 표시하지 않습니다.",
  CLIENT_REJECTED: "표시 거부: 응답 검증에 실패해 아무것도 표시하지 않습니다.",
  ERROR: "오류: 미리보기를 불러오지 못했습니다. 아무것도 표시하지 않습니다.",
};
const STATE_DETAIL = {
  NEEDS_REVIEW: "검토되지 않은 모델 문장, 바뀐 원천 자료 또는 복원된 권리 때문에 사람의 검토가 필요합니다. 이 데모에는 실제 검토자가 없습니다.",
  BLOCKED: "검증 실패, 권리 회수 또는 허용되지 않은 내용 때문에 차단되었습니다. 이전에 보이던 인용도 모두 지웠습니다.",
};
const SOURCE_NAME = { "src:arc-01": "ARC-01", "src:arc-02": "ARC-02" };

const BLOCK_KEYS = {
  notice: ["text"], step: ["text"], heading: ["text"],
  "source-quote": ["sourceLabel", "quote", "evidenceLabel"],
  "comparison-row": ["label", "leftSourceLabel", "rightSourceLabel", "left", "right", "evidenceLabel"],
};
const TOP_KEYS = ["apiVersion", "scenarioId", "kind", "reviewMode", "demoSimulation", "publishable", "historicalTruthVerified",
  "policyVersion", "adapterVersion", "blocks", "review", "sources", "evidence", "responseDigest"];
const HEX64 = /^[0-9a-f]{64}$/;
const CODE = /^[A-Z][A-Z0-9_]{1,47}$/;
const SINK = /^\/[A-Za-z0-9_/]{1,120}$/;
const FIELD = /^[a-z][A-Za-z0-9]{0,31}$/;
const SOURCE_ID = /^src:[a-z0-9][a-z0-9._-]{2,63}$/;
/** Display text: no markup characters, controls, invisible formatting, URL or scheme shapes, or encoded characters. */
const UNSAFE = /[<>]|[\u0000-\u001f\u007f-\u009f]|[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|:\/\/|\bwww\.|\b(?:javascript|vbscript|data|file|blob|https?)\s*:|&#|&[a-z]+;|%[0-9a-f]{2}/i;

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (o, keys) => isObj(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
export const safeText = (s) => typeof s === "string" && s.length >= 1 && s.length <= 600 && !UNSAFE.test(s);
const safeOrNull = (s) => s === null || safeText(s);
const hexOrNull = (s) => s === null || (typeof s === "string" && HEX64.test(s));
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 10000;

/** Canonical JSON (sorted keys, integers only) for the response digest. */
export function canonicalJson(v) {
  if (v === null || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("non-integer");
    return String(v);
  }
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  throw new Error("unsupported value");
}

/** Full structural and content check of a preview response. Nothing is rendered unless this returns ok. */
export function validateResponse(r) {
  const bad = (reason) => ({ ok: false, reason });
  if (!exactKeys(r, TOP_KEYS)) return bad("TOP_LEVEL_KEYS");
  if (r.apiVersion !== API_VERSION || r.policyVersion !== POLICY_VERSION || r.adapterVersion !== ADAPTER_VERSION) return bad("VERSION");
  if (!SCENARIOS.includes(r.scenarioId) || !KINDS.includes(r.kind)) return bad("ENUM");
  if (r.reviewMode !== "DEMO_SIMULATION" || r.demoSimulation !== true || r.publishable !== false || r.historicalTruthVerified !== false) return bad("FLAGS");
  if (typeof r.responseDigest !== "string" || !HEX64.test(r.responseDigest)) return bad("DIGEST_SHAPE");
  if (!Array.isArray(r.blocks) || r.blocks.length > 64 || (r.kind !== "DEMO_PREVIEW" && r.blocks.length !== 0)) return bad("BLOCKS");
  for (const b of r.blocks) {
    if (!exactKeys(b, ["kind", "display", "evidence", "digest"]) || !Object.hasOwn(BLOCK_KEYS, b.kind)) return bad("BLOCK_KIND");
    const keys = BLOCK_KEYS[b.kind];
    if (!exactKeys(b.display, keys)) return bad("BLOCK_DISPLAY_KEYS");
    if (!keys.every((k) => safeText(b.display[k]))) return bad("BLOCK_TEXT");
    const quote = b.kind === "source-quote" || b.kind === "comparison-row";
    if (quote ? b.evidence !== "SOURCE_QUOTE_PRESENT" : b.evidence !== null) return bad("BLOCK_EVIDENCE");
    if (typeof b.digest !== "string" || !HEX64.test(b.digest)) return bad("BLOCK_DIGEST");
  }
  const v = r.review;
  if (!exactKeys(v, ["blockedIssues", "reviewIssues", "codes", "pendingSinks", "guardFailures"]) || !count(v.blockedIssues) || !count(v.reviewIssues)) return bad("REVIEW");
  if (![v.codes, v.guardFailures].every((a) => Array.isArray(a) && a.length <= 64 && a.every((c) => typeof c === "string" && CODE.test(c)))) return bad("REVIEW_CODES");
  if (!Array.isArray(v.pendingSinks) || v.pendingSinks.length > 64 || !v.pendingSinks.every((s) => typeof s === "string" && SINK.test(s))) return bad("REVIEW_SINKS");
  if (!Array.isArray(r.sources) || r.sources.length !== 2) return bad("SOURCES");
  for (const s of r.sources) {
    if (!exactKeys(s, ["label", "recordType", "statusField", "statusValue", "assetSha256", "rights", "rightsHistory"])) return bad("SOURCE_KEYS");
    if (!safeOrNull(s.label) || !safeOrNull(s.recordType) || !safeOrNull(s.statusValue) || !FIELD.test(s.statusField) || !hexOrNull(s.assetSha256)) return bad("SOURCE_VALUES");
    if (!(s.rights === null || CODE.test(s.rights)) || !Array.isArray(s.rightsHistory) || !s.rightsHistory.every((x) => typeof x === "string" && CODE.test(x))) return bad("SOURCE_RIGHTS");
  }
  const e = r.evidence;
  const digests = ["b5OutputDigest", "sourceDigest", "specSha256", "snapshotSha256", "registerSha256", "validationReportSha256", "runtimeResultSha256", "b4RecordSha256", "ledgerAssetSha256"];
  if (!exactKeys(e, ["b2Verdict", ...digests, "baseline", "change"]) || !CODE.test(e.b2Verdict) || !digests.every((k) => hexOrNull(e[k]))) return bad("EVIDENCE");
  if (!exactKeys(e.baseline, ["sourceDigest", "snapshotSha256", "ledgerAssetSha256"]) || !Object.values(e.baseline).every(hexOrNull)) return bad("EVIDENCE_BASELINE");
  const c = e.change;
  if (c !== null) {
    if (!isObj(c) || !SOURCE_ID.test(c.sourceId)) return bad("EVIDENCE_CHANGE");
    if (c.kind === "SOURCE_FIELD" ? !(exactKeys(c, ["kind", "sourceId", "field"]) && FIELD.test(c.field))
      : !(c.kind === "RIGHTS" && exactKeys(c, ["kind", "sourceId", "history"]) && Array.isArray(c.history) && c.history.every((x) => typeof x === "string" && CODE.test(x)))) {
      return bad("EVIDENCE_CHANGE");
    }
  }
  return { ok: true };
}

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls !== undefined) n.setAttribute("class", cls);
  if (text !== undefined) n.textContent = text;
  return n;
}
function list(doc, items, cls, empty) {
  const ul = el(doc, "ul", cls);
  if (items.length === 0) ul.appendChild(el(doc, "li", undefined, empty));
  for (const i of items) ul.appendChild(el(doc, "li", undefined, i));
  return ul;
}
function pairs(doc, rows) {
  const dl = el(doc, "dl", "pairs");
  for (const [k, v, cls] of rows) {
    dl.appendChild(el(doc, "dt", undefined, k));
    dl.appendChild(el(doc, "dd", cls, v));
  }
  return dl;
}
const blockNode = (doc, kind, cls) => {
  const n = el(doc, kind === "heading" ? "h3" : kind === "step" ? "p" : kind === "source-quote" ? "figure" : "div", cls);
  n.setAttribute("data-b5-block", kind);
  return n;
};

/** Visitor preview. Only DEMO_PREVIEW renders B5.2 blocks; other kinds render fixed local copy and issue codes. */
export function renderPreview(doc, container, r) {
  const nodes = [];
  if (r.kind !== "DEMO_PREVIEW") {
    const box = el(doc, "div", r.kind === "BLOCKED" ? "state state-blocked" : "state state-review");
    box.appendChild(el(doc, "p", "state-title", STATUS_TEXT[r.kind]));
    box.appendChild(el(doc, "p", undefined, STATE_DETAIL[r.kind]));
    box.appendChild(el(doc, "p", "small", "표시된 B5.2 블록: 0개. 아래는 이유를 나타내는 코드입니다(문장 아님)."));
    box.appendChild(list(doc, r.review.codes, "codes", "코드 없음"));
    nodes.push(box);
    container.replaceChildren(...nodes);
    return 0;
  }
  for (const b of r.blocks) {
    const d = b.display;
    let n;
    if (b.kind === "notice" || b.kind === "step" || b.kind === "heading") {
      n = blockNode(doc, b.kind, `b5-${b.kind}`);
      if (b.kind === "notice") n.appendChild(el(doc, "p", undefined, d.text));
      else n.textContent = d.text;
    } else if (b.kind === "source-quote") {
      n = blockNode(doc, "source-quote", "b5-quote");
      const q = el(doc, "blockquote");
      q.appendChild(el(doc, "p", undefined, d.quote));
      n.appendChild(q);
      const cap = el(doc, "figcaption");
      cap.appendChild(el(doc, "span", "source-label", d.sourceLabel));
      cap.appendChild(el(doc, "span", "quote-label", QUOTE_LABEL_KO));
      cap.appendChild(el(doc, "span", "evidence-en", d.evidenceLabel));
      n.appendChild(cap);
    } else {
      n = blockNode(doc, "comparison-row", "b5-compare");
      n.appendChild(el(doc, "h4", undefined, d.label));
      n.appendChild(pairs(doc, [[d.leftSourceLabel, d.left, "quote-text"], [d.rightSourceLabel, d.right, "quote-text"]]));
      n.appendChild(el(doc, "p", "quote-label", QUOTE_LABEL_KO));
      n.appendChild(el(doc, "p", "evidence-en", d.evidenceLabel));
    }
    nodes.push(n);
  }
  container.replaceChildren(...nodes);
  return r.blocks.length;
}

/** Curator review queue: counts, codes and sink paths only. No reviewer identity, no approval control. */
export function renderQueue(doc, container, r) {
  const nodes = [
    el(doc, "p", "banner", "DEMO_SIMULATION · 실제 큐레이터 없음 · 승인 권한 없음 · 게시 안 됨 (publishable: false)"),
    pairs(doc, [["결과 상태", r.kind], ["차단 이슈", String(r.review.blockedIssues)], ["검토 필요 이슈", String(r.review.reviewIssues)],
      ["보류된 출력 위치", String(r.review.pendingSinks.length)], ["화면 검증 실패", String(r.review.guardFailures.length)]]),
    el(doc, "h3", undefined, "이슈 코드"), list(doc, r.review.codes, "codes", "없음"),
    el(doc, "h3", undefined, "검토를 기다리는 출력 위치 (내용은 보내지도 표시하지도 않음)"), list(doc, r.review.pendingSinks, "codes", "없음"),
    el(doc, "p", "small", "이 단계에는 검토·승인 기능이 없습니다. 질문 2개는 검토되지 않았으므로 표시하지 않습니다."),
  ];
  container.replaceChildren(...nodes);
}

/** Source intake: the two fictional records from the trusted fixture, values only while their rights allow it. */
export function renderIntake(doc, container, r) {
  const nodes = r.sources.map((s) => {
    const card = el(doc, "article", "card");
    card.appendChild(el(doc, "h3", undefined, s.label ?? "알 수 없는 기록"));
    card.appendChild(el(doc, "p", "badge", "FICTIONAL SYNTHETIC · 실제 소장품 아님"));
    const hidden = "표시 안 함 (권리 확인 필요)";
    card.appendChild(pairs(doc, [["기록 유형", s.recordType ?? hidden], [s.statusField, s.statusValue ?? hidden],
      ["자산 SHA-256", s.assetSha256 ?? "없음", "digest"], ["현재 권리", s.rights ?? "없음"], ["권리 이력", s.rightsHistory.join(" → ") || "없음"]]));
    return card;
  });
  container.replaceChildren(...nodes);
}

/** Evidence change: before/after digests and the trust-state timeline, as technical evidence, never as approval. */
export function renderEvidence(doc, container, r) {
  const e = r.evidence;
  const c = e.change;
  const what = c === null ? "변경 없음 (기준 상태)"
    : c.kind === "SOURCE_FIELD" ? `${SOURCE_NAME[c.sourceId] ?? "기록"}의 ${c.field} 필드 값이 바뀜 (값은 증거 다이제스트로만 표시)`
      : `${SOURCE_NAME[c.sourceId] ?? "기록"} 권리 이력: ${c.history.join(" → ")}`;
  const d = (v) => v ?? "없음";
  const nodes = [
    pairs(doc, [["시나리오", SCENARIO_LABEL[r.scenarioId]], ["변경", what]]),
    el(doc, "h3", undefined, "변경 전후 다이제스트"),
    pairs(doc, [
      ["출처 다이제스트 (기준)", d(e.baseline.sourceDigest), "digest"], ["출처 다이제스트 (현재)", d(e.sourceDigest), "digest"],
      ["스냅샷 SHA-256 (기준)", d(e.baseline.snapshotSha256), "digest"], ["스냅샷 SHA-256 (현재)", d(e.snapshotSha256), "digest"],
      ["ARC-02 자산 SHA-256 (기준)", d(e.baseline.ledgerAssetSha256), "digest"], ["ARC-02 자산 SHA-256 (현재)", d(e.ledgerAssetSha256), "digest"],
    ]),
    el(doc, "h3", undefined, "신뢰 상태 타임라인"),
    (() => {
      const ol = el(doc, "ol", "timeline");
      for (const t of [
        "1. 신뢰 스냅샷과 권리 대장 (합성 자료, DEMO_SIMULATION)",
        `2. B1/B2 검증 판정: ${e.b2Verdict}`,
        `3. B3 실행 결과 SHA-256: ${d(e.runtimeResultSha256)}`,
        `4. B4 통합 기록 SHA-256: ${d(e.b4RecordSha256)}`,
        `5. B5.2 출력 다이제스트: ${d(e.b5OutputDigest)}`,
        `6. 결과: ${r.kind}`,
      ]) ol.appendChild(el(doc, "li", "digest-line", t));
      return ol;
    })(),
  ];
  if (r.scenarioId === "RESTORE_RIGHTS") nodes.push(el(doc, "p", "state-review", "권리를 복원해도 다시 검토해야 합니다. 자동 승인이나 자동 게시는 없습니다."));
  container.replaceChildren(...nodes);
}

/**
 * Scenario controller. select() clears every dynamic region synchronously, then requests; a response is applied only if
 * it belongs to the latest selection (monotonic sequence plus AbortController), passed validation and its digest matched.
 */
export function createController({ doc, regions, fetchPreview, sha256Hex, onSettled }) {
  let seq = 0;
  let inflight = null;
  const setStatus = (state) => {
    regions.status.textContent = STATUS_TEXT[state];
    regions.status.setAttribute("data-state", state);
  };
  const clearAll = () => {
    for (const k of ["preview", "queue", "intake", "evidence"]) regions[k].replaceChildren();
  };
  async function select(id) {
    if (!SCENARIOS.includes(id)) return;
    seq += 1;
    const mine = seq;
    if (inflight !== null) inflight.abort();
    clearAll();
    setStatus("LOADING");
    const ac = new AbortController();
    inflight = ac;
    let res;
    try {
      res = await fetchPreview(id, ac.signal);
    } catch {
      if (mine === seq) {
        setStatus("ERROR");
        onSettled?.("ERROR", id);
      }
      return;
    }
    if (mine !== seq) return;
    const r = res.json;
    if (res.status !== 200) {
      setStatus("ERROR");
      onSettled?.("ERROR", id);
      return;
    }
    let ok = validateResponse(r).ok && r.scenarioId === id;
    if (ok) {
      const { responseDigest, ...body } = r;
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
      setStatus("CLIENT_REJECTED");
      onSettled?.("CLIENT_REJECTED", id);
      return;
    }
    renderIntake(doc, regions.intake, r);
    renderQueue(doc, regions.queue, r);
    renderEvidence(doc, regions.evidence, r);
    renderPreview(doc, regions.preview, r);
    setStatus(r.kind);
    onSettled?.(r.kind, id);
  }
  return { select, current: () => seq };
}
