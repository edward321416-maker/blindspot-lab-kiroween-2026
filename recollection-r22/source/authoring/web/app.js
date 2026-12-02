// R2.2 authoring MVP page. Draws the server's JSON view with createElement/textContent only. Every request carries a
// sequence number; an answer is drawn only if it is the newest request's answer or it reports a newer state version, so
// a late answer (for example a slow generation) never overwrites a newer screen.
const $ = (id) => document.getElementById(id);
let session = null;
let shownVersion = -1;
let seq = 0;
let current = null;
let busy = false;
/** The last refusal code of the newest request (or of a generation answer); kept across redraws so it stays visible. */
let notice = "";

const STATUS = {
  LOADING: "불러오는 중…",
  NO_DRAFT: "초안 없음: 기록을 저장하고 AI로 질문을 생성하세요. · No draft yet.",
  GENERATING: "생성 중: 로컬 모델이 질문을 쓰고 있습니다. 처음 실행하면 모델을 불러오느라 몇 분 걸릴 수 있습니다. 결과는 원문 대조를 통과한 것만 받습니다. · Generating… (the first run can take minutes while the local model loads)",
  HOLD: "보류: 원문으로 뒷받침되는 질문이 두 개가 안 되거나, 근거가 두 기록을 모두 다루지 않습니다. 검토로 넘어갈 수 없습니다. · Held: not enough grounded evidence.",
  NEEDS_REVIEW: "검토 필요: AI 초안 질문은 데모 검토 전까지 방문자에게 보이지 않습니다. · NEEDS_REVIEW",
  CURRENT: "데모 검토됨: 두 질문이 지금의 원문·권리·문구에 묶였습니다. 실제 학예사 승인은 아닙니다. · CURRENT (demo review)",
  STALE: "검토 무효: 원문·권리·문구가 바뀌어 이전 검토가 무효입니다. 방문자 체험을 내렸습니다. · STALE",
  BLOCKED: "차단: 권리가 회수되어 기록 내용, 초안 문장, 방문자 체험을 모두 숨겼습니다. · BLOCKED (rights withdrawn)",
  ERROR: "오류: 요청을 처리하지 못했습니다. · Error",
};
const STANCE = { RECORDED_VALUE: "원문 기록", INFERENCE: "추론 (사람 검토 필요)", WITHHOLD_JUDGEMENT: "판단 보류" };
const EXAMPLE = [
  { label: "등대 일지 (가상)", title: "북항 등대 근무 일지 1907년 3월 (가상 기록)",
    text: "가상의 등대지기 일지다. 3월 2일 밤 폭풍으로 등불이 꺼졌다고 적혀 있다. 3월 4일에 새 렌즈를 설치했다는 기록은 없고, 렌즈 주문서를 보냈다고만 적혀 있다." },
  { label: "항구 소식지 (가상)", title: "북항 소식지 1907년 3월 10일자 (가상 기록)",
    text: "가상의 항구 소식지 기사다. 기사는 등대가 3월 8일부터 다시 불을 밝혔다고 전한다. 새 렌즈가 도착했는지는 쓰지 않았고, 등대지기의 이름도 나오지 않는다." },
];

const el = (tag, cls, text) => {
  const x = document.createElement(tag);
  if (cls) x.className = cls;
  if (text !== undefined) x.textContent = text;
  return x;
};
const bi = (tag, cls, ko, en) => {
  const x = el(tag, cls, ko);
  const s = el("span", "en", en);
  s.lang = "en";
  x.appendChild(s);
  return x;
};
const btn = (label, onClick, opts = {}) => {
  const b = el("button", opts.primary ? "primary" : "", label);
  b.type = "button";
  if (opts.key) b.dataset.key = opts.key;
  if (opts.disabled) b.disabled = true;
  b.addEventListener("click", onClick);
  return b;
};
const kv = (rows) => {
  const dl = el("dl", "kv");
  for (const [k, v] of rows) { dl.appendChild(el("dt", "", k)); dl.appendChild(el("dd", "", v)); }
  return dl;
};
const short = (h) => (typeof h === "string" ? `${h.slice(0, 12)}…` : "없음");

async function post(path, body) {
  const mine = ++seq;
  const headers = { "content-type": "application/json" };
  if (session) headers["x-authoring-session"] = session;
  let res, json;
  try {
    res = await fetch(path, { method: "POST", headers, body: JSON.stringify(body), credentials: "omit", cache: "no-store", redirect: "error" });
    json = await res.json();
  } catch {
    if (mine === seq) setStatus("ERROR", "연결 실패 · connection failed");
    return null;
  }
  // A generation answer at the same state version was computed after the generation ended, so it is the fresher view of
  // the same state (it clears "generating" after a refused late answer). Redaction is the server's and is identical.
  const gen = path === "/api/generate";
  if (mine === seq || gen) notice = res.ok ? "" : (json?.error ?? `HTTP ${res.status}`);
  if (json && json.view && (json.view.stateVersion > shownVersion || (json.view.stateVersion === shownVersion && (mine === seq || gen)) || shownVersion < 0)) draw(json.view);
  else if (notice) setNotice(notice);
  return json;
}
function setStatus(state, extra) {
  $("status").dataset.state = state;
  $("status").textContent = STATUS[state] ?? state;
  $("reasons").textContent = extra ?? "";
}
function setNotice(code) {
  const base = current && current.reasons.length ? `이유 · reasons: ${current.reasons.join(", ")} · ` : "";
  $("reasons").textContent = `${base}요청 거부 · refused: ${code}`;
}

function draw(v) {
  current = v;
  shownVersion = v.stateVersion;
  setStatus(v.generating ? "GENERATING" : v.status, v.reasons.length ? `이유 · reasons: ${v.reasons.join(", ")}` : "");
  if (notice) setNotice(notice);
  const p = $("provider");
  p.dataset.live = v.provider.available ? "yes" : "no";
  p.textContent = v.provider.available ? `생성기 · generator: ${v.provider.kind} · ${v.provider.name} · 모델 ${v.provider.model} · digest ${short(v.provider.modelDigest)} (이 컴퓨터의 로컬 모델, 외부 전송 없음)`
    : "생성기 없음: HOLD_LIVE_PROVIDER (승인된 실시간 모델이 없어 생성할 수 없습니다)";
  $("language").value = v.language;
  drawInputs(v);
  drawMeta(v);
  drawSources(v);
  drawDraft(v);
  drawVisitor(v);
  drawChange(v);
  drawEngine(v);
  $("generate").disabled = busy || !v.provider.available || v.records.some((r) => r.rights === "REVOKED");
  $("review").disabled = busy || v.status !== "NEEDS_REVIEW" && v.status !== "STALE" || !v.draft || v.draft.status !== "NEEDS_REVIEW" || v.draft.withheld;
}

function drawInputs(v) {
  const box = $("record-inputs");
  if (box.dataset.ready === "1") {
    // Inputs always show the server's current records; a withdrawn record's text is removed from every form value.
    for (const r of v.records) {
      const revoked = r.rights === "REVOKED";
      box.querySelector(`[data-doc="${r.docId}"] .rights`).textContent = revoked ? "권리 회수됨 · REVOKED (내용 숨김)" : `권리 · rights: ${r.rights}`;
      for (const k of ["label", "title", "text"]) {
        const f = $(`in-${r.docId}-${k}`);
        f.value = k === "label" ? r.label : (r[k] ?? "");
        f.disabled = revoked;
      }
    }
    return;
  }
  box.replaceChildren(...v.records.map((r) => {
    const c = el("div", "card");
    c.dataset.doc = r.docId;
    c.appendChild(el("h3", "", `${r.docId}`));
    for (const [k, label, tag] of [["label", "이름 · label", "input"], ["title", "제목 · title", "input"], ["text", "본문 · text", "textarea"]]) {
      const id = `in-${r.docId}-${k}`;
      const l = el("label", "", label);
      l.htmlFor = id;
      const f = el(tag);
      if (tag === "input") f.type = "text";
      f.id = id;
      f.value = r[k] ?? "";
      c.appendChild(l);
      c.appendChild(f);
    }
    c.appendChild(el("p", "small rights", `권리 · rights: ${r.rights}`));
    return c;
  }));
  box.dataset.ready = "1";
}
const readInputs = () => ["doc-a", "doc-b"].map((d) => ({ label: $(`in-${d}-label`).value, title: $(`in-${d}-title`).value, text: $(`in-${d}-text`).value }));

function drawMeta(v) {
  const m = $("draft-meta");
  const d = v.draft;
  if (!d) { m.replaceChildren(bi("p", "small", "아직 생성하지 않았습니다.", "Nothing generated yet.")); return; }
  const nodes = [kv([["생성기", `${d.provider.kind} · ${d.provider.name} · ${d.provider.model}`], ["모델 digest", d.provider.modelDigest ?? "unknown"],
    ["사용량", `입력 토큰 ${d.usage.promptTokens ?? "?"} · 출력 토큰 ${d.usage.outputTokens ?? "?"} · ${d.usage.ms} ms`], ["프롬프트 SHA-256", short(d.request.promptSha256)],
    ["원문 묶음 SHA-256", short(d.request.sourceSetSha256)], ["응답 SHA-256", short(d.rawResponseSha256)], ["초안 상태", d.status]])];
  if (d.holdReasons.length) nodes.push(el("p", "bad", `보류 이유 · hold: ${d.holdReasons.join(", ")}`));
  if (d.rejected.length) {
    nodes.push(bi("p", "warn", `원문 대조에서 거부된 항목 ${d.rejected.length}개`, `${d.rejected.length} item(s) rejected by grounding`));
    const ul = el("ul", "codes");
    for (const r of d.rejected) ul.appendChild(el("li", "", `${r.questionIndex === null ? "응답 전체" : `질문 ${r.questionIndex + 1}`}: ${r.code}${r.detail ? ` (${r.detail})` : ""}`));
    nodes.push(ul);
  }
  m.replaceChildren(...nodes);
}

function highlighted(text, spans) {
  const p = el("div", "src-text");
  let at = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start < at) continue;
    p.appendChild(document.createTextNode(text.slice(at, s.start)));
    const mk = el("mark", "", text.slice(s.start, s.end));
    mk.dataset.evidence = s.key;
    p.appendChild(mk);
    at = s.end;
  }
  p.appendChild(document.createTextNode(text.slice(at)));
  return p;
}
function drawSources(v) {
  $("sources").replaceChildren(...v.records.map((r) => {
    const c = el("div", "card");
    c.appendChild(el("h3", "", `${r.docId} · ${r.label}`));
    if (r.text === null) { c.appendChild(el("p", "held", "권리 회수됨: 이 기록의 내용을 표시하지 않습니다. · Rights withdrawn: content hidden.")); return c; }
    c.appendChild(el("p", "small", "제목 · title"));
    c.appendChild(highlighted(r.title, r.highlights.filter((h) => h.field === "title")));
    c.appendChild(el("p", "small", "본문 · text"));
    c.appendChild(highlighted(r.text, r.highlights.filter((h) => h.field === "text")));
    for (const w of r.warnings) c.appendChild(el("p", "warn", `주의: 지시문처럼 보이는 부분 [${w.start}–${w.end}]은 데이터로만 다루며 인용으로 쓸 수 없습니다 (${w.code}).`));
    return c;
  }));
}

function drawDraft(v) {
  const box = $("draft");
  const d = v.draft;
  if (!d) { box.replaceChildren(); $("receipts").replaceChildren(); return; }
  if (d.withheld) {
    box.replaceChildren(el("p", "held", "권리가 회수되어 초안 문장과 인용을 숨겼습니다. · Draft withheld while rights are withdrawn."));
    $("receipts").replaceChildren(...v.review.receipts.map((r) => el("p", "bad", `${r.questionId} 영수증 ${short(r.receiptDigest)} · 확인 불가 · unavailable: ${(v.review.receiptChecks[r.questionId]?.reasons ?? ["BINDING_UNAVAILABLE"]).join(", ")}`)));
    return;
  }
  box.replaceChildren(...d.questions.map((q) => {
    const c = el("div", "q");
    c.dataset.question = q.questionId;
    c.appendChild(el("span", "badge", `${q.questionId} · ${q.textKind} · ${v.status === "CURRENT" ? "DEMO 검토됨" : "NEEDS_REVIEW"}`));
    const tid = `edit-${q.questionId}-text`;
    const l = el("label", "", "질문 문장 (모델 작성, 수정 가능) · question (model-written, editable)");
    l.htmlFor = tid;
    const t = el("textarea");
    t.id = tid;
    t.value = q.text;
    t.rows = 2;
    c.appendChild(l);
    c.appendChild(t);
    const opts = {};
    for (const o of q.options) {
      const oid = `edit-${o.choiceId}`;
      const ol = el("label", "", `${o.choiceId} · ${STANCE[o.stance]}${o.evidenceId ? ` · 근거 ${o.evidenceId}` : ""}`);
      ol.htmlFor = oid;
      const oi = el("input");
      oi.type = "text";
      oi.id = oid;
      oi.value = o.text;
      opts[o.choiceId] = oi;
      c.appendChild(ol);
      c.appendChild(oi);
    }
    c.appendChild(bi("p", "small", "근거 인용 (원문과 정확히 일치해야 함, 수정 불가)", "Evidence (must match the record exactly; not editable)"));
    for (const e of q.evidence) {
      const qd = el("div", "quote");
      qd.dataset.evidence = e.evidenceId;
      qd.appendChild(el("strong", "", `${e.evidenceId} · ${e.docId} ${e.field} [${e.start}–${e.end}] · `));
      qd.appendChild(el("span", e.currentlyFound ? "ok" : "bad", e.currentlyFound ? "DIRECT_QUOTE 원문 일치 ✓" : `현재 원문에서 찾을 수 없음 (${e.brokenCode})`));
      qd.appendChild(el("div", "", `“${e.quote}”`));
      c.appendChild(qd);
    }
    c.appendChild(btn("문장 수정 저장 · save wording", () => void act({ action: "EDIT_QUESTION", questionId: q.questionId, text: t.value,
      options: Object.fromEntries(Object.entries(opts).map(([k, i]) => [k, i.value])) }), { key: `save-${q.questionId}` }));
    return c;
  }));
  const rc = v.review.receipts.length === 0 ? [bi("p", "small", "데모 영수증 없음 (검토 전)", "No demo receipt yet")] : v.review.receipts.map((r) => {
    const ch = v.review.receiptChecks[r.questionId];
    return el("p", ch?.ok ? "ok" : "bad", `${r.questionId} 영수증 ${short(r.receiptDigest)} · ${r.generator} · ${ch?.ok ? "유효 · valid" : `무효 · void: ${(ch?.reasons ?? []).join(", ")}`}`);
  });
  $("receipts").replaceChildren(...rc);
}

function drawVisitor(v) {
  const box = $("visitor");
  if (!v.visitor) {
    box.replaceChildren(el("p", v.status === "BLOCKED" ? "held" : "small", v.status === "BLOCKED" ? "방문자 체험 없음: 권리가 회수되었습니다." : "방문자 체험 없음: 데모 검토된 현재 질문이 없습니다. · No visitor experience until a current demo review."));
    return;
  }
  box.replaceChildren(...v.visitor.questions.map((q) => {
    const c = el("div", "q");
    c.dataset.visitorQuestion = q.questionId;
    c.appendChild(el("span", "badge", "DEMO_ONLY · 데모 검토된 AI 초안 질문 (학예사 승인 아님)"));
    c.appendChild(el("h3", "", `${q.questionId}. ${q.text}`));
    const fs1 = el("fieldset");
    fs1.appendChild(el("legend", "", "1) 근거로 쓸 원문 인용 · evidence quote"));
    for (const e of q.evidence) {
      const row = el("div", "radio-row");
      const i = el("input");
      i.type = "radio"; i.name = `${q.questionId}-ev`; i.value = e.evidenceId; i.id = `v-${e.evidenceId}`;
      if (q.choice?.evidenceId === e.evidenceId) i.checked = true;
      const l = el("label", "", `${e.sourceLabel}: “${e.quote}” · ${e.evidenceLabel}`);
      l.htmlFor = i.id;
      row.append(i, l);
      fs1.appendChild(row);
    }
    const fs2 = el("fieldset");
    fs2.appendChild(el("legend", "", "2) 생각에 가까운 선택지 (맞고 틀림 판정 없음) · option"));
    for (const o of q.options) {
      const row = el("div", "radio-row");
      const i = el("input");
      i.type = "radio"; i.name = `${q.questionId}-op`; i.value = o.choiceId; i.id = `v-${o.choiceId}`;
      if (q.choice?.choiceId === o.choiceId) i.checked = true;
      const l = el("label", "", `${STANCE[o.stance]} — ${o.text}`);
      l.htmlFor = i.id;
      row.append(i, l);
      fs2.appendChild(row);
    }
    c.append(fs1, fs2, btn(`${q.questionId} 근거와 선택 기록 · record`, () => {
      const ev = fs1.querySelector("input:checked")?.value;
      const op = fs2.querySelector("input:checked")?.value;
      if (!ev || !op) { setNotice("근거와 선택지를 하나씩 고르세요"); return; }
      void act({ action: "VISITOR_SELECT", questionId: q.questionId, evidenceId: ev, choiceId: op, receiptDigest: q.receiptDigest });
    }, { key: `submit-${q.questionId}` }));
    if (q.choice) c.appendChild(el("p", "ack", `선택한 근거를 기록했습니다: ${q.choice.choiceId} · ${q.choice.evidenceId}`));
    return c;
  }));
}

function drawChange(v) {
  $("change").replaceChildren(...v.records.map((r) => {
    const c = el("div", "card");
    c.appendChild(el("h3", "", `${r.docId} · ${r.label} · 권리 ${r.rights} (${r.rightsLog.join(" → ")})`));
    if (r.text !== null) {
      const id = `mut-${r.docId}`;
      const l = el("label", "", "원천 본문 바꾸기 · edit the source text");
      l.htmlFor = id;
      const t = el("textarea");
      t.id = id;
      t.value = r.text;
      t.rows = 4;
      c.append(l, t);
      const row = el("div", "row");
      row.append(btn("원천 바꾸기 저장 · save change", () => void act({ action: "MUTATE_SOURCE", docId: r.docId, text: t.value }), { key: `mutate-${r.docId}` }),
        btn("끝에 문장 하나 덧붙이기 · append a sentence", () => void act({ action: "MUTATE_SOURCE", docId: r.docId, text: `${r.text} (가상 정정: 이 문장은 나중에 덧붙였다.)`.slice(0, 1000) }), { key: `append-${r.docId}` }));
      c.appendChild(row);
    }
    const row2 = el("div", "row");
    row2.append(btn("권리 회수 · withdraw rights", () => void act({ action: "REVOKE_RIGHTS", docId: r.docId }), { key: `revoke-${r.docId}`, disabled: r.rights === "REVOKED" }),
      btn("권리 복원 · restore rights", () => void act({ action: "RESTORE_RIGHTS", docId: r.docId }), { key: `restore-${r.docId}`, disabled: r.rights !== "REVOKED" }));
    c.appendChild(row2);
    return c;
  }));
}

function drawEngine(v) {
  const q = v.b5.quote, d = v.b5.draft;
  $("engine").replaceChildren(kv([
    ["B2 판정 (인용 spec)", q ? q.b2Verdict : "없음"], ["B5.2 방문자 출력 (인용 spec)", q ? `${q.kind} · 블록 ${q.blocks} · ${q.codes.join(", ") || "코드 없음"}` : "없음"],
    ["B5.2 (AI 질문 포함 초안 spec)", d ? `${d.kind} · 보류 ${d.pending} · ${d.codes.join(", ") || "코드 없음"}` : "없음"],
    ["인용 spec SHA-256", q ? short(q.specSha256) : "없음"], ["원천 스냅샷 SHA-256", q ? short(q.snapshotSha256) : "없음"], ["B5.2 출력 다이제스트", q ? short(q.outputDigest) : "없음"],
    ["버전", `${v.authoringVersion} · ${v.viewVersion} · state ${v.stateVersion} · 마지막 변경 ${v.lastChange}`],
  ]), bi("p", "small", "AI가 쓴 질문 문장은 원래 B5.2 정책에서 계속 '검토 안 된 모델 문장'으로 보류됩니다. 방문자에게는 이 저작 경로의 데모 검토 영수증이 유효할 때만 보입니다.",
    "The original B5.2 policy keeps holding the model's question wording as unreviewed model text; visitors see it only while this path's demo-review receipts are valid."));
}

async function act(body) {
  busy = true;
  try { await post("/api/act", body); } finally { busy = false; if (current) draw(current); }
}

$("set-records").addEventListener("click", () => void act({ action: "SET_RECORDS", records: readInputs(), language: $("language").value }));
$("example").addEventListener("click", () => {
  EXAMPLE.forEach((r, i) => { const d = ["doc-a", "doc-b"][i]; $(`in-${d}-label`).value = r.label; $(`in-${d}-title`).value = r.title; $(`in-${d}-text`).value = r.text; });
});
$("generate").addEventListener("click", async () => {
  busy = true;
  setStatus("GENERATING");
  $("generate").disabled = true;
  try {
    const typed = readInputs();
    const stored = current?.records.map((r) => ({ label: r.label, title: r.title ?? "", text: r.text ?? "" })) ?? [];
    if (JSON.stringify(typed) !== JSON.stringify(stored) || current?.language !== $("language").value) {
      const s = await post("/api/act", { action: "SET_RECORDS", records: typed, language: $("language").value });
      if (!s || s.error) return;
      setStatus("GENERATING");
    }
    await post("/api/generate", {});
  } finally { busy = false; if (current) draw(current); }
});
$("review").addEventListener("click", () => void act({ action: "DEMO_MARK_REVIEWED", draftSha256: current?.draft?.draftSha256 }));

const r = await post("/api/session", {});
if (r && r.session) { session = r.session; draw(r.view); }
