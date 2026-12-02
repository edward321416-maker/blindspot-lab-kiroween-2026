// R2.2 end-to-end check of the RUNNING authoring site in real headless Edge (DevTools protocol, Node 24 built-ins).
// Pastes two new fictional records, presses Generate (live local model), inspects grounded quotes and highlights, edits
// and demo-reviews, plays the visitor part, mutates a source, withdraws and restores rights, and re-reviews. After the
// withdrawal every DOM, attribute, form value, title and accessibility-tree sink is scanned for the withdrawn record's
// text, the draft wording and the quotes. Screenshots at each state. Writes only into --out. Exit 0 = all checks passed.
//   node tools/authoring/e2e-qa.ts --url http://127.0.0.1:8790/ --out <dir>
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type J = Record<string, any>;
const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const URL_ = arg("--url");
const OUT = arg("--out");
if (!URL_ || !OUT || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(URL_)) { console.log("usage: --url http://127.0.0.1:<port>/ --out <dir>"); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const EXE = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => existsSync(p)) as string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// A fourth fictional pair, written for this browser check only.
const RECORDS = [
  { label: "정류장 시간표 (가상)", title: "동문 버스 정류장 시간표, 1974년 겨울 (가상 기록)",
    text: "가상의 버스 시간표다. 첫차는 오전 6시 10분에 떠난다고 적혀 있다. 눈이 오는 날의 운행 여부는 적혀 있지 않다. 막차 시간은 종이가 찢어져 읽을 수 없다." },
  { label: "주민 일기 (가상)", title: "동문 주민의 일기, 1974년 12월 18일 (가상 기록)",
    text: "가상의 일기다. 아침에 눈이 많이 와서 첫차를 한 시간 넘게 기다렸다고 적혀 있다. 버스가 결국 왔는지는 쓰지 않았다. 일기를 쓴 사람의 이름은 나오지 않는다." },
];
const steps: { id: string; title: string; pass: boolean; measured: J }[] = [];
const step = (id: string, title: string, ok: boolean, measured: J) => { steps.push({ id, title, pass: ok, measured }); console.log(`${id} ${ok ? "PASS" : "FAIL"} ${title}${ok ? "" : ` :: ${JSON.stringify(measured).slice(0, 500)}`}`); };
const shots: string[] = [];

const profile = mkdtempSync(join(tmpdir(), "r22a-e2e-"));
const proc = spawn(EXE, ["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--disable-gpu", "--disable-extensions", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
let port = 0;
for (let i = 0; i < 200 && !port; i++) { await sleep(50); try { port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch { /* wait */ } }
const version = String((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser);
const target = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as J[]).find((t) => t.type === "page") as J;
const ws = new WebSocket(String(target.webSocketDebuggerUrl));
await new Promise((ok) => ws.addEventListener("open", ok, { once: true }));
let id = 0;
const pending = new Map<number, (m: J) => void>();
const errors: string[] = [];
const requests: { url: string; method: string }[] = [];
ws.addEventListener("message", (e) => {
  const m = JSON.parse(String(e.data)) as J;
  if (m.id && pending.has(m.id)) { pending.get(m.id)?.(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text));
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && !/favicon/.test(String(m.params.entry.url))) errors.push(String(m.params.entry.text));
  if (m.method === "Network.requestWillBeSent") requests.push({ url: String(m.params.request.url), method: String(m.params.request.method) });
});
const send = (method: string, params: J = {}): Promise<J> => new Promise((ok, fail) => { const n = ++id; pending.set(n, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expression: string): Promise<any> => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)); return r.result?.value; };
for (const d of ["Page", "Runtime", "Network", "Log", "Accessibility"]) await send(`${d}.enable`);
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
const until = async (expr: string, ms: number) => { for (let t = 0; t < ms; t += 100) { if (await ev(expr)) return true; await sleep(100); } return false; };
const state = () => ev(`document.getElementById("status").dataset.state`);
const waitState = (s: string, ms = 15000) => until(`document.getElementById("status").dataset.state === ${JSON.stringify(s)}`, ms);
const click = (sel: string) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
async function shot(name: string, sel?: string) {
  if (sel) await ev(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "start" })`); else await ev("window.scrollTo(0,0)");
  await sleep(150);
  const r = await send("Page.captureScreenshot", { format: "png" });
  const f = `E2E_${name}.png`;
  writeFileSync(join(OUT as string, f), Buffer.from(r.data, "base64"));
  shots.push(f);
}
async function fullShot(name: string) {
  const { cssContentSize } = await send("Page.getLayoutMetrics");
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: Math.min(Math.ceil(cssContentSize.height), 9000), scale: 1 } });
  const f = `E2E_${name}_full.png`;
  writeFileSync(join(OUT as string, f), Buffer.from(r.data, "base64"));
  shots.push(f);
}
async function sinks(list: string[]) {
  const dom = await ev(`(() => { const L = ${JSON.stringify(list)}; const hits = []; const t = document.documentElement.textContent;
    for (const s of L) { if (t.includes(s)) hits.push("text:" + s.slice(0, 20)); if (document.title.includes(s)) hits.push("title"); }
    for (const el of document.querySelectorAll("*")) for (const a of el.attributes) for (const s of L) if (a.value.includes(s)) hits.push(el.tagName + "@" + a.name);
    for (const el of document.querySelectorAll("input,textarea,select,button")) for (const s of L) if (String(el.value ?? "").includes(s)) hits.push(el.tagName + ".value:" + s.slice(0, 20));
    return hits; })()`);
  const { nodes } = await send("Accessibility.getFullAXTree");
  const ax: string[] = [];
  for (const n of nodes as J[]) for (const k of ["name", "description", "value"]) { const v = String(n[k]?.value ?? ""); for (const s of list) if (v.includes(s)) ax.push(`ax.${k}:${s.slice(0, 20)}`); }
  return [...dom, ...new Set(ax)];
}

try {
  await send("Page.navigate", { url: URL_ });
  const loaded = await waitState("NO_DRAFT");
  const providerText = await ev(`document.getElementById("provider").textContent`);
  step("E01", "Open the authoring site: NO_DRAFT, the live local model is named", loaded && /LIVE_MODEL/.test(providerText) && /gemma4/.test(providerText), { providerText });
  await shot("01_open");

  // Paste two new records (typed into the real inputs) and press Generate.
  await ev(`(() => { const R = ${JSON.stringify(RECORDS)}; ["doc-a","doc-b"].forEach((d, i) => { for (const k of ["label","title","text"]) { const f = document.getElementById("in-" + d + "-" + k); f.value = R[i][k]; f.dispatchEvent(new Event("input", { bubbles: true })); } }); document.getElementById("language").value = "ko"; return true; })()`);
  await shot("02_pasted");
  const t0 = Date.now();
  await click("#generate");
  await until(`document.getElementById("status").dataset.state === "GENERATING"`, 3000);
  const generated = await until(`["NEEDS_REVIEW","HOLD","ERROR"].includes(document.getElementById("status").dataset.state)`, 300000);
  const gst = await state();
  const meta = await ev(`document.getElementById("draft-meta").textContent`);
  step("E02", "Generate with the live local model: a grounded draft arrives and is NEEDS_REVIEW", generated && gst === "NEEDS_REVIEW", { state: gst, ms: Date.now() - t0, meta: meta.slice(0, 300) });
  await shot("03_generated", "#h-generate");

  // Exact quotes and highlights.
  const ev1 = await ev(`(() => { const qs = [...document.querySelectorAll("#draft .q")]; const quotes = [...document.querySelectorAll("#draft .quote")].map((q) => q.textContent);
    const marks = [...document.querySelectorAll("#sources mark")].map((m) => m.textContent); const src = [...document.querySelectorAll("#sources .src-text")].map((x) => x.textContent).join("\\n");
    return { questions: qs.map((q) => q.querySelector("textarea").value), quotes, marks, allMarksInSource: marks.every((m) => src.includes(m)), ok: quotes.every((q) => q.includes("원문 일치")) }; })()`);
  const allRecordText = RECORDS.map((r) => r.title + "\n" + r.text).join("\n");
  step("E03", "Inspect evidence: every quote is marked as an exact match and highlighted in the source", ev1.questions.length === 2 && ev1.quotes.length >= 2 && ev1.ok && ev1.marks.length >= 2 && ev1.marks.every((m: string) => allRecordText.includes(m)), ev1);
  await shot("04_evidence", "#h-evidence");
  const novel = ev1.questions.every((q: string) => q.length > 5 && !RECORDS.some((r) => r.text.includes(q)));
  step("E04", "The questions are newly written (not copies of the records) and the visitor part is empty before review", novel && (await ev(`document.querySelectorAll("[data-visitor-question]").length`)) === 0, { questions: ev1.questions });

  // Edit Q1 wording, save; then demo review.
  await ev(`(() => { const t = document.getElementById("edit-Q1-text"); t.value = t.value.replace(/\\s*$/, "") + " (검토자 수정)"; return true; })()`);
  await click(`[data-key="save-Q1"]`);
  const edited = await until(`document.getElementById("edit-Q1-text")?.value.includes("(검토자 수정)") && document.getElementById("status").dataset.state === "NEEDS_REVIEW"`, 10000);
  step("E05", "Edit the generated wording: saved, still NEEDS_REVIEW", edited, { state: await state() });
  await shot("05_edited", "#h-review");
  await click("#review");
  const cur = await waitState("CURRENT");
  const vq = await ev(`[...document.querySelectorAll("[data-visitor-question]")].map((q) => ({ id: q.dataset.visitorQuestion, ev: q.querySelectorAll('input[name$="-ev"]').length, op: q.querySelectorAll('input[name$="-op"]').length, h: q.querySelector("h3").textContent }))`);
  step("E06", "Demo review (DEMO_ONLY): CURRENT; the visitor part shows the two reviewed questions with quote and option choices", cur && vq.length === 2 && vq.every((q: J) => q.ev >= 1 && q.op === 3) && vq[0].h.includes("(검토자 수정)"), { vq });
  await shot("06_reviewed_visitor", "#h-visitor");

  // Play: answer both questions.
  for (const q of ["Q1", "Q2"]) {
    await ev(`(() => { document.querySelector('input[name="${q}-ev"]').click(); document.querySelector('input[name="${q}-op"]').click(); return true; })()`);
    await click(`[data-key="submit-${q}"]`);
    await until(`!!document.querySelector('[data-visitor-question="${q}"] .ack')`, 8000);
  }
  const acks = await ev(`document.querySelectorAll("#visitor .ack").length`);
  const verdict = await ev(`/정답|오답|correct|incorrect/i.test(document.getElementById("visitor").textContent)`);
  step("E07", "Play the visitor part: both answers recorded with a neutral acknowledgement", acks === 2 && !verdict, { acks, verdict });
  await fullShot("07_played");

  // Mutate the source: append a sentence to doc-a.
  await click(`[data-key="append-doc-a"]`);
  const stale = await waitState("STALE");
  const r1 = await ev(`({ reasons: document.getElementById("reasons").textContent, visitor: document.querySelectorAll("[data-visitor-question]").length, receipts: document.getElementById("receipts").textContent })`);
  step("E08", "Mutate the source: STALE, receipts void with SOURCE_CHANGED, visitor part removed", stale && r1.visitor === 0 && /SOURCE_CHANGED/.test(r1.receipts), r1);
  await shot("08_source_changed", "#h-review");
  await click("#review");
  const cur2 = await waitState("CURRENT");
  step("E09", "Re-review after the change: CURRENT again", cur2, { state: await state() });

  // Withdraw rights of doc-b: everything from doc-b and all draft wording disappears.
  // Quotes from the withdrawn record (doc-b). doc-a stays the author's own unrevoked record and remains visible.
  const quotesNow = await ev(`[...document.querySelectorAll("#draft .quote")].filter((q) => q.querySelector("strong").textContent.includes("doc-b")).map((q) => q.querySelector("div").textContent.replace(/^“|”$/g, ""))`);
  const wording = await ev(`[...document.querySelectorAll("#draft textarea")].map((t) => t.value)`);
  await click(`[data-key="revoke-doc-b"]`);
  const blocked = await waitState("BLOCKED");
  const protectedText = [RECORDS[1].title, RECORDS[1].text, ...RECORDS[1].text.split(". ").filter((s) => s.length > 10), ...quotesNow.filter((q: string) => q.length >= 8), ...wording];
  const hits = await sinks(protectedText);
  const receiptsText = await ev(`document.getElementById("receipts").textContent`);
  step("E10", "Withdraw rights: BLOCKED; receipts unavailable; no withdrawn text, quote or draft wording in DOM, attributes, form values, title or accessibility tree", blocked && hits.length === 0
    && !/valid|유효/.test(receiptsText.replace(/unavailable/g, "")) && /BINDING_UNAVAILABLE/.test(receiptsText)
    && (await ev(`document.querySelectorAll("[data-visitor-question]").length`)) === 0 && (await ev(`document.getElementById("review").disabled`)) === true, { hits: hits.slice(0, 10), checked: protectedText.length });
  await fullShot("10_revoked");

  // Restore: still needs a new review.
  await click(`[data-key="restore-doc-b"]`);
  const st3 = await waitState("STALE");
  const r3 = await ev(`({ reasons: document.getElementById("reasons").textContent, visitor: document.querySelectorAll("[data-visitor-question]").length, engine: document.getElementById("engine").textContent })`);
  step("E11", "Restore rights: STALE with RIGHTS_RESTORED_PENDING_REVIEW; no visitor part until a new review", st3 && r3.visitor === 0 && /RIGHTS_RESTORED_PENDING_REVIEW/.test(r3.reasons + r3.engine), { reasons: r3.reasons });
  await shot("11_restored", "#h-review");
  await click("#review");
  const cur3 = await waitState("CURRENT");
  step("E12", "Re-review after the restore: CURRENT, visitor part back", cur3 && (await ev(`document.querySelectorAll("[data-visitor-question]").length`)) === 2, { state: await state() });
  await shot("12_rereviewed", "#h-visitor");

  // Engine evidence on the page, reload, traffic.
  const eng = await ev(`document.getElementById("engine").textContent`);
  step("E13", "Engine evidence: B2 VALID, B5.2 DEMO_PREVIEW for quotes, and the original B5.2 holds the AI wording as UNREVIEWED_MODEL_TEXT", /VALID/.test(eng) && /DEMO_PREVIEW/.test(eng) && /UNREVIEWED_MODEL_TEXT/.test(eng), { eng: eng.slice(0, 400) });
  await send("Page.reload", { ignoreCache: true });
  const fresh = await waitState("NO_DRAFT");
  step("E14", "Reload: a new session with no draft", fresh, { state: await state() });
  const origin = URL_.slice(0, -1);
  const foreign = requests.filter((r) => !r.url.startsWith(origin + "/"));
  step("E15", "Only same-origin requests from the page (the model is called by the server, not the browser); no page errors", foreign.length === 0 && errors.length === 0, { foreign, errors, requests: requests.length });
} catch (e) {
  step("E99", "unexpected error", false, { error: String(e) });
} finally {
  writeFileSync(join(OUT, "R22_E2E_QA.json"), JSON.stringify({ tool: "tools/authoring/e2e-qa.ts", url: URL_, browser: version, at: new Date().toISOString(),
    passed: steps.filter((s) => s.pass).length, total: steps.length, steps, screenshots: shots }, null, 2));
  console.log(`browser ${version}; checks ${steps.length}, passed ${steps.filter((s) => s.pass).length}; screenshots ${shots.length}`);
  ws.close();
  proc.kill();
}
await sleep(800);
process.exit(steps.every((s) => s.pass) && steps.length === 15 ? 0 : 1);
