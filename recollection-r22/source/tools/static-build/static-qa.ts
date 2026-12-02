// R1 static judge build (staging; ADR-0013 draft): real headless Edge check of the static build (CDP over Node 24
// built-ins; no npm package). The build is served by a plain GET-only static file server that sends no security headers,
// as a static host would; the page's own CSP meta applies. Walks ARC and EXH-11/ACC-24 through review, visitor choices,
// source change, rights revocation (full DOM, attribute, form value, title and accessibility-tree check), restoration
// needing a new review, the fifth-screen preview hold, a case switch, a delayed answer, independent sessions in two tabs
// and a separate browser context, a tampered fixture (fail closed), two narrow widths and same-origin traffic.
// Writes only into --out. Exit code 0 means all 12 checks passed.
// Run: node tools/static-build/static-qa.ts --out <dir>
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { build } from "./build.ts";

type J = Record<string, any>;
const arg = (n: string): string | undefined => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const OUT = arg("--out");
if (OUT === undefined) {
  console.log("usage: node tools/static-build/static-qa.ts --out <dir>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const EXE = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => existsSync(p));
const ARC_TEXT = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service.", "NOT_RECORDED", "IN_SERVICE"];
const ACC_TEXT = ["ACC-24 Accession Register Entry (fictional)", "A fictional accession register entry that records object OBJ-7731 as accessioned in 1935.",
  "It does not mention any exhibition.", "ACCESSIONED", "LOAN_ONLY", "EXH-11 Lantern Gallery Exhibition Plan (fictional)",
  "A fictional planning memo that proposes showing object OBJ-7731 in a lantern exhibition in 1932."];
/**
 * The frozen D2-V1A protocol identifiers (data-action and data-focus-key of two static buttons) contain ARC value words.
 * They are not record content, but a full attribute scan matches them, so exact matches are reported separately as a known
 * finding (ADR-0012 kept the names) instead of being counted as clean. Any other attribute match fails.
 */
const LEGACY_IDS = ["SET_LEDGER_IN_SERVICE", "SET_LEDGER_NOT_RECORDED", "act-SET_LEDGER_IN_SERVICE", "act-SET_LEDGER_NOT_RECORDED"];
const ARC_Q1 = "계획서에서 'PROPOSED'라는 기록만으로 실제 운영이 이루어졌다고 결론지을 수 있나요?";
const FORBIDDEN = ["정답입니다", "오답입니다", "역사적으로 사실입니다", "CORRECT", "INCORRECT"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const results: Record<string, { pass: boolean; measured: J; problems: string[] }> = {};
const record = (id: string, measured: J, problems: string[]) => {
  results[id] = { pass: problems.length === 0, measured, problems };
  console.log(`${id} ${problems.length === 0 ? "PASS" : "FAIL"} ${problems.join(" | ")}`.slice(0, 600));
};
const shots: { file: string; sha256: string; caption: string }[] = [];
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8" };

/** A plain static file server: GET only, files under `dir` only, no security headers (the page brings its own CSP). */
function serve(dir: string): Promise<{ server: Server; origin: string; log: { method: string; url: string; status: number }[] }> {
  const log: { method: string; url: string; status: number }[] = [];
  const server = createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    const rel = url === "/" ? "index.html" : decodeURIComponent(url.slice(1));
    const p = resolve(dir, normalize(rel));
    const done = (status: number, body: Buffer | string, type = "text/plain; charset=utf-8") => {
      log.push({ method: req.method ?? "", url, status });
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    if (req.method !== "GET") return done(405, "method");
    if (!p.startsWith(resolve(dir)) || !existsSync(p)) return done(404, "not found");
    try {
      return done(200, readFileSync(p), TYPES[extname(p)] ?? "application/octet-stream");
    } catch {
      return done(404, "not found");
    }
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, log })));
}

const sinks = (list: string[]) => `(() => {
  const L = ${JSON.stringify(list)}; const hits = []; const legacy = []; const LEGACY = ${JSON.stringify(LEGACY_IDS)};
  const text = document.body.textContent;
  for (const s of L) { if (text.includes(s)) hits.push("text:" + s); if (document.title.includes(s)) hits.push("title:" + s); }
  for (const el of document.querySelectorAll("*")) for (const a of el.attributes) for (const s of L) if (a.value.includes(s)) (LEGACY.includes(a.value) ? legacy : hits).push(el.tagName + "@" + a.name + "=" + a.value);
  for (const el of document.querySelectorAll("input,textarea,select,button")) for (const s of L) if (String(el.value ?? "").includes(s)) hits.push(el.tagName + ".value:" + s);
  return { hits, legacy: [...new Set(legacy)], blocks: document.querySelectorAll("[data-q-block],[data-b5-block]").length };
})()`;

class Tab {
  private id = 0;
  private wait = new Map<number, (m: J) => void>();
  private loaded: () => void = () => undefined;
  readonly exceptions: string[] = [];
  readonly consoleErrors: string[] = [];
  readonly requests: { url: string; method: string }[] = [];
  private ws: WebSocket;
  readonly name: string;
  constructor(ws: WebSocket, name: string) {
    this.ws = ws;
    this.name = name;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as J;
      if (m.id !== undefined) {
        this.wait.get(m.id)?.(m);
        this.wait.delete(m.id);
      } else if (m.method === "Page.loadEventFired") this.loaded();
      else if (m.method === "Runtime.exceptionThrown") this.exceptions.push(String(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text));
      else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") this.consoleErrors.push(JSON.stringify(m.params.args?.map((a: J) => a.value ?? a.description)));
      else if (m.method === "Log.entryAdded" && m.params.entry?.level === "error" && !/favicon/.test(String(m.params.entry.url))) this.consoleErrors.push(String(m.params.entry.text));
      else if (m.method === "Network.requestWillBeSent") this.requests.push({ url: String(m.params.request?.url), method: String(m.params.request?.method) });
    });
  }
  static async attach(devtools: number, targetId: string, name: string): Promise<Tab> {
    const ws = new WebSocket(`ws://127.0.0.1:${devtools}/devtools/page/${targetId}`);
    await new Promise((ok) => ws.addEventListener("open", ok, { once: true }));
    const t = new Tab(ws, name);
    for (const d of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "Accessibility.enable"]) await t.send(d);
    await t.send("Network.setCacheDisabled", { cacheDisabled: true });
    await t.width(1280);
    await t.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    return t;
  }
  send(method: string, params: J = {}): Promise<J> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.wait.set(id, (m) => (m.error ? fail(new Error(`${this.name} ${method}: ${m.error.message}`)) : ok(m.result))));
  }
  width(w: number): Promise<J> {
    return this.send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  }
  async ev(expression: string): Promise<any> {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${this.name} evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text} :: ${expression.slice(0, 80)}`);
    return r.result?.value;
  }
  async nav(url: string): Promise<void> {
    const done = new Promise<void>((ok) => { this.loaded = ok; });
    await this.send("Page.navigate", { url });
    await Promise.race([done, sleep(8000)]);
  }
  async waitFor(expression: string, ms = 6000): Promise<any> {
    for (let t = 0; t < ms; t += 25) {
      const v = await this.ev(expression);
      if (v) return v;
      await sleep(25);
    }
    return null;
  }
  click(sel: string): Promise<number> {
    return this.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error(${JSON.stringify(`missing ${sel}`)}); e.click(); return 1; })()`);
  }
  screen(n: string): Promise<number> {
    return this.click(`#nav-${n}`);
  }
  settled(state: string, ms = 6000): Promise<any> {
    return this.waitFor(`document.body.getAttribute("data-settled") === ${JSON.stringify(state)}`, ms);
  }
  /** Click a control and wait until the controller has settled in `state` after it. */
  async act(sel: string, state: string): Promise<boolean> {
    await this.ev(`document.body.removeAttribute("data-settled")`);
    await this.click(sel);
    return (await this.settled(state)) === true;
  }
  async review(): Promise<boolean> {
    await this.screen("editorial");
    return this.act(`[data-focus-key="review"]`, "CURRENT");
  }
  blocks(sel = "[data-q-block],[data-b5-block]"): Promise<number> {
    return this.ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  }
  text(id: string): Promise<string> {
    return this.ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`);
  }
  async axHits(list: string[]): Promise<string[]> {
    const { nodes } = await this.send("Accessibility.getFullAXTree");
    const hits: string[] = [];
    for (const n of nodes as J[]) for (const k of ["name", "description", "value"]) {
      const v = String(n[k]?.value ?? "");
      for (const s of list) if (v.includes(s)) hits.push(`${n.role?.value}.${k}:${s}`);
    }
    return [...new Set(hits)];
  }
  async allSinks(list: string[]): Promise<J> {
    return { ...(await this.ev(sinks(list))), ax: await this.axHits(list) };
  }
  async shot(file: string, caption: string, scrollTo?: string): Promise<void> {
    await this.ev(scrollTo === undefined ? "window.scrollTo(0, 0)" : `document.querySelector(${JSON.stringify(scrollTo)})?.scrollIntoView({ block: "start" })`);
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    const buf = Buffer.from(r.data as string, "base64");
    writeFileSync(join(OUT as string, file), buf);
    shots.push({ file, sha256: sha(buf), caption });
  }
  close(): void {
    this.ws.close();
  }
}

/** Revocation check of one case: every sink is clean, the preview screen is held; restore needs a new review. */
async function revokeCycle(T: Tab, protectedText: string[], label: string, shotPrefix: string): Promise<{ m: J; p: string[] }> {
  const p: string[] = [];
  await T.screen("visitor");
  const before = await T.allSinks(protectedText);
  await T.screen("change");
  const revoked = await T.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED");
  await T.waitFor(`document.body.getAttribute("data-preview") === "RIGHTS_WITHHELD"`, 3000);
  await T.screen("visitor");
  const after = await T.allSinks(protectedText);
  await T.shot(`${shotPrefix}_revoked_visitor.png`, `${label}: 권리 회수 직후 방문자 화면 (BLOCKED)`);
  await T.screen("preview");
  const pv = { state: await T.ev(`document.getElementById("pv-status").getAttribute("data-state")`), blocks: await T.blocks("[data-b5-block]") };
  await T.shot(`${shotPrefix}_revoked_preview.png`, `${label}: 권리 회수 중 5번 미리보기 화면 (RIGHTS_WITHHELD)`);
  const review = await T.ev(`(() => { const b = document.querySelector('[data-focus-key="review"]'); return b === null ? "ABSENT" : b.hasAttribute("disabled") ? "DISABLED" : "ENABLED"; })()`);
  const controls = await T.ev(`["RESTORE_RIGHTS","RESET"].map((a) => { const b = document.querySelector('[data-action="' + a + '"]'); return b !== null && !b.disabled; })`);
  await T.screen("change");
  const stale = await T.act(`[data-focus-key="act-RESTORE_RIGHTS"]`, "STALE");
  const restored = { qBlocks: await T.blocks("[data-q-block]"), b5: /B5\.2 결과(NEEDS_REVIEW · [A-Z_, ]+)/.exec(await T.text("change-body"))?.[1] ?? null,
    preview: await T.ev(`document.body.getAttribute("data-preview")`) };
  await T.shot(`${shotPrefix}_restored_needs_review.png`, `${label}: 권리 복원 뒤 이전 검토가 되살아나지 않음 (STALE)`, "#change-body");
  const re = await T.review();
  await T.waitFor(`document.body.getAttribute("data-preview") === "DEMO_PREVIEW"`, 3000);
  const back = { qBlocks: await T.blocks("[data-q-block]"), preview: await T.ev(`document.body.getAttribute("data-preview")`), pvBlocks: await T.blocks("#pv-blocks [data-b5-block]") };
  const m = { before: before.hits.length, revoked, after, pv, review, controls, stale, restored, re, back };
  if (before.hits.length === 0) p.push("setup: protected content was not on screen");
  if (!revoked || after.hits.length || after.ax.length || after.blocks !== 0) p.push(`revoked sinks ${JSON.stringify(after).slice(0, 200)}`);
  if (pv.state !== "RIGHTS_WITHHELD" || pv.blocks !== 0) p.push(`preview ${JSON.stringify(pv)}`);
  if (review !== "ABSENT" && review !== "DISABLED") p.push(`review control ${review}`);
  if (!controls.every(Boolean)) p.push("restore/reset controls unavailable");
  if (!stale || restored.qBlocks !== 0 || !String(restored.b5).includes("RIGHTS_RESTORED_PENDING_REVIEW") || restored.preview !== "RIGHTS_WITHHELD") p.push(`restored ${JSON.stringify(restored)}`);
  if (!re || back.qBlocks !== 2 || back.preview !== "DEMO_PREVIEW" || back.pvBlocks !== 11) p.push(`re-review ${JSON.stringify(back)}`);
  return { m, p };
}

async function main(): Promise<void> {
  if (EXE === undefined) {
    console.log("UI_NOT_TESTED: Edge not found");
    process.exit(2);
  }
  const work = mkdtempSync(join(tmpdir(), "r1-static-qa-"));
  const dist = join(work, "dist");
  // --dist <dir>: check this prebuilt static site (for example the packaged release candidate) instead of building one.
  const prebuilt = arg("--dist");
  if (prebuilt !== undefined) cpSync(prebuilt, dist, { recursive: true });
  else build(dist);
  const tampered = join(work, "tampered");
  cpSync(dist, tampered, { recursive: true });
  const tp = join(tampered, "data/tests/fixtures/d2_v1b/exh-acc-register-v1.json");
  writeFileSync(tp, readFileSync(tp, "utf8").replace('"accessionStatus": "DEMO_OWNED"', '"accessionStatus": "RESTRICTED"'));
  const site = await serve(dist);
  const bad = await serve(tampered);
  const profile = mkdtempSync(join(tmpdir(), "r1-static-profile-"));
  const browser = spawn(EXE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability", "--no-pings",
    "--disable-client-side-phishing-detection", "--metrics-recording-only", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"], { stdio: "ignore", windowsHide: true });
  const tabs: Tab[] = [];
  let product = "";
  let bws: WebSocket | null = null;
  try {
    let devtools = 0;
    for (let i = 0; i < 100 && devtools === 0; i++) {
      await sleep(100);
      try {
        const f = join(profile, "DevToolsActivePort");
        if (existsSync(f)) devtools = Number(readFileSync(f, "utf8").split(/\r?\n/)[0]) || 0;
      } catch {
        // still being written
      }
    }
    const version = (await (await fetch(`http://127.0.0.1:${devtools}/json/version`)).json()) as J;
    product = String(version.Browser);
    const b = new WebSocket(String(version.webSocketDebuggerUrl));
    bws = b;
    await new Promise((ok) => b.addEventListener("open", ok, { once: true }));
    let bid = 0;
    const bwait = new Map<number, (m: J) => void>();
    b.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as J;
      if (m.id !== undefined) bwait.get(m.id)?.(m);
    });
    const bsend = (method: string, params: J = {}): Promise<J> => {
      const id = ++bid;
      b.send(JSON.stringify({ id, method, params }));
      return new Promise((ok, fail) => bwait.set(id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result))));
    };
    const make = async (name: string, browserContextId?: string) => {
      const { targetId } = await bsend("Target.createTarget", { url: "about:blank", newWindow: true, ...(browserContextId ? { browserContextId } : {}) });
      const x = await Tab.attach(devtools, String(targetId), name);
      tabs.push(x);
      return x;
    };
    const A = await make("A");

    // ---------- ST-01: the static page starts, re-checks every trusted input and shows the default case, server-less ----------
    {
      await A.nav(`${site.origin}/`);
      const ok = await A.settled("PENDING", 8000);
      const m = { started: ok === true, csp: await A.ev(`document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? null`),
        caseTitle: (await A.text("intake-cards")).includes("ARC-01 계획서 · ARC-02 장부"), quoteBlocks: await A.blocks("#visitor-preview [data-b5-block]"), previewBlocks: await A.blocks("#pv-blocks [data-b5-block]"),
        preview: await A.waitFor(`document.body.getAttribute("data-preview")`, 3000), dataRequests: site.log.filter((r) => r.url.startsWith("/data/")).length };
      await A.shot("ST01_static_start_arc_pending.png", "정적 빌드 첫 화면: 서버 없이 ARC 사례 로드 (PENDING)");
      const p: string[] = [];
      if (!m.started || !m.caseTitle || m.quoteBlocks !== 11 || m.previewBlocks !== 11 || m.preview !== "DEMO_PREVIEW") p.push(`start ${JSON.stringify(m)}`);
      if (!String(m.csp).startsWith("default-src 'none'; script-src 'self'")) p.push("csp");
      if (m.dataRequests < 13) p.push(`trusted inputs fetched ${m.dataRequests}`);
      record("ST-01", m, p);
    }

    // ---------- ST-02: ARC through review, visitor choices, source change and re-review (frozen D2-V1A text) ----------
    {
      const p: string[] = [];
      const rev = await A.review();
      await A.screen("visitor");
      const q = await A.text("visitor-questions");
      await A.shot("ST02a_arc_reviewed_questions.png", "ARC 데모 검토 뒤 질문 두 개", "#visitor-questions");
      await A.click("#Q1-evidence-0");
      await A.click("#Q1-choice-2");
      await A.click(`[data-focus-key="submit-Q1"]`);
      const ack = await A.waitFor(`document.getElementById("visitor-questions").textContent.includes("선택한 근거를 기록했습니다: Q1-C")`);
      await A.screen("change");
      const stale = await A.act(`[data-focus-key="act-SET_LEDGER_IN_SERVICE"]`, "STALE");
      const staleQ = await A.blocks("[data-q-block]");
      const re = await A.review();
      await A.screen("visitor");
      const q2 = await A.text("visitor-questions");
      await A.screen("change");
      const back = await A.act(`[data-focus-key="act-SET_LEDGER_NOT_RECORDED"]`, "STALE");
      const re2 = await A.review();
      const m = { reviewed: rev, frozenQ1: q.includes(ARC_Q1), ack: ack === true, stale, staleQ, re, q2InService: q2.includes("serviceStatus 값은 IN_SERVICE이다"), back, re2,
        forbidden: FORBIDDEN.filter((s) => q.includes(s)) };
      if (!m.reviewed || !m.frozenQ1 || !m.ack) p.push(`review ${JSON.stringify(m)}`);
      if (!m.stale || m.staleQ !== 0 || !m.re || !m.q2InService || !m.back || !m.re2) p.push(`change ${JSON.stringify(m)}`);
      if (m.forbidden.length) p.push("judgement text");
      record("ST-02", m, p);
    }

    // ---------- ST-03: ARC rights revocation: every sink clean, preview held, restore needs a new review ----------
    {
      const { m, p } = await revokeCycle(A, ARC_TEXT, "ARC", "ST03_arc");
      record("ST-03", m, p);
    }

    // ---------- ST-04: EXH-11 / ACC-24: select, review, visitor answers, neutral feedback ----------
    {
      const p: string[] = [];
      await A.screen("intake");
      await A.ev(`document.body.removeAttribute("data-settled")`);
      await A.click(`[data-focus-key="case-exh-acc-museum"]`);
      const sel = await A.settled("PENDING");
      const intake = await A.text("intake-cards");
      await A.shot("ST04a_museum_intake.png", "EXH-11 / ACC-24 사례 선택 (정적 빌드)");
      await A.screen("editorial");
      const ed = await A.text("editorial-body");
      const rev = await A.review();
      await A.screen("visitor");
      await A.click("#Q1-evidence-0");
      await A.click("#Q1-choice-2");
      await A.click(`[data-focus-key="submit-Q1"]`);
      await A.waitFor(`document.getElementById("visitor-questions").textContent.includes("선택한 근거를 기록했습니다: Q1-C")`);
      await A.click("#Q2-evidence-1");
      await A.click("#Q2-choice-0");
      await A.click(`[data-focus-key="submit-Q2"]`);
      const done = await A.waitFor(`document.getElementById("visitor-questions").textContent.includes("두 질문을 탐험했습니다")`);
      const body = await A.ev("document.body.textContent");
      await A.shot("ST04b_museum_visitor_completed.png", "EXH-11 / ACC-24 방문자 응답 완료: 중립 확인 문구", "#visitor-questions .completion");
      const m = { selected: sel === true, intakeHas: ["EXH-11 (fictional exhibition plan)", "ACC-24 (fictional accession register)", "PROPOSED", "ACCESSIONED", "clm:acc24-status [0–11]"].filter((s) => intake.includes(s)).length,
        authorship: ed.includes("DEVELOPER_SESSION_EDITORIAL_TEMPLATE"), reviewed: rev, completed: done === true, forbidden: FORBIDDEN.filter((s) => body.includes(s)) };
      if (!m.selected || m.intakeHas !== 5 || !m.authorship || !m.reviewed || !m.completed || m.forbidden.length) p.push(JSON.stringify(m));
      record("ST-04", m, p);
    }

    // ---------- ST-05: ACC-24 accession-status change: both receipts stale; re-review binds LOAN_ONLY ----------
    {
      const p: string[] = [];
      await A.screen("change");
      const stale = await A.act(`[data-focus-key="act-SET_LEDGER_IN_SERVICE"]`, "STALE");
      const ed = await A.text("editorial-body");
      const reasons = (ed.match(/데모 영수증 무효: [A-Z_, ]+/g) ?? []).map((x: string) => x.includes("SOURCE_CHANGED"));
      await A.shot("ST05a_museum_source_changed.png", "ACC-24 accessionStatus → LOAN_ONLY: 두 영수증 무효 (STALE)", "#change-body");
      const re = await A.review();
      await A.screen("visitor");
      const q = await A.text("visitor-questions");
      await A.shot("ST05b_museum_rereviewed.png", "다시 검토: Q2가 LOAN_ONLY에 묶임", "[data-q-block=\"Q2\"]");
      await A.screen("change");
      const back = await A.act(`[data-focus-key="act-SET_LEDGER_NOT_RECORDED"]`, "STALE");
      const re2 = await A.review();
      const m = { stale, reasons, re, loanOnly: q.includes("accessionStatus 값은 LOAN_ONLY이다"), back, re2 };
      if (!stale || reasons.length !== 2 || !reasons.every(Boolean) || !re || !m.loanOnly || !back || !re2) p.push(JSON.stringify(m));
      record("ST-05", m, p);
    }

    // ---------- ST-06: ACC-24 revocation: every sink clean, preview held, restore needs a new review ----------
    {
      const { m, p } = await revokeCycle(A, ACC_TEXT, "EXH-11/ACC-24", "ST06_museum");
      record("ST-06", m, p);
    }

    // ---------- ST-07: a case switch keeps the revocation of the other case; RESET of that case ends the hold ----------
    {
      const p: string[] = [];
      await A.screen("change");
      await A.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED");
      await A.screen("intake");
      await A.ev(`document.body.removeAttribute("data-settled")`);
      await A.click(`[data-focus-key="case-arc-archive-detective"]`);
      const arc = await A.waitFor(`["PENDING","CURRENT","STALE"].includes(document.body.getAttribute("data-settled"))`);
      await A.waitFor(`document.body.getAttribute("data-preview") === "RIGHTS_WITHHELD"`, 3000);
      const m1 = { arc: arc === true, heldLabel: (await A.text("intake-cards")).includes("(권리 보류 중)"), preview: await A.ev(`document.body.getAttribute("data-preview")`),
        accHits: (await A.allSinks(ACC_TEXT)).hits };
      await A.shot("ST07_case_switch_hold_kept.png", "ARC로 전환해도 박물관 사례 회수는 유지, 미리보기 보류");
      await A.ev(`document.body.removeAttribute("data-settled")`);
      await A.click(`[data-focus-key="case-exh-acc-museum"]`);
      const blocked = await A.settled("BLOCKED");
      await A.screen("change");
      const reset = await A.act(`[data-focus-key="act-RESET"]`, "PENDING");
      const freed = await A.waitFor(`document.body.getAttribute("data-preview") === "DEMO_PREVIEW"`, 3000);
      const m = { ...m1, blocked: blocked === true, reset, freed: freed === true };
      if (!m.arc || !m.heldLabel || m.preview !== "RIGHTS_WITHHELD" || m.accHits.length || !m.blocked || !m.reset || !m.freed) p.push(JSON.stringify(m));
      record("ST-07", m, p);
    }

    // ---------- ST-08: in real Edge, the shipped modules never paint an answer computed before a revocation ----------
    {
      const p: string[] = [];
      const r = await A.ev(`(async () => {
        const host = await import("./static-host.js"); await import("./node-shims.js"); const render = await import("./viewer/demo-render.js");
        const h = await host.loadHost(async (rel) => new Uint8Array(await (await fetch("data/" + rel, { cache: "no-store" })).arrayBuffer()));
        h.demo('{"action":"SELECT_CASE","caseId":"exh-acc-museum"}');
        const s = JSON.parse(h.demo('{"action":"STATE"}').text);
        h.demo(JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: s.draftsDigest }));
        const regions = {}; for (const k of ["status","intake","editorial","preview","questions","change","trace"]) regions[k] = document.createElement("div");
        const held = []; let hold = false;
        const post = host.transport(h.demo, (f) => (hold ? held.push(f) : setTimeout(f, 0)));
        const sha256Hex = async (t) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))), (b) => b.toString(16).padStart(2, "0")).join("");
        const ctl = render.createDemoController({ doc: document, regions, post, sha256Hex });
        await ctl.act({ action: "STATE" });
        const before = regions.questions.querySelectorAll("[data-q-block]").length;
        hold = true; const pending = ctl.revalidate(); await new Promise((r) => setTimeout(r, 20)); hold = false;
        const rv = JSON.parse(h.demo('{"action":"REVOKE_RIGHTS"}').text);
        await ctl.serverSignal(rv.stateVersion);
        const cleared = regions.questions.querySelectorAll("[data-q-block]").length;
        const heldCount = held.length; for (const f of held.splice(0)) f(); await pending;
        for (let i = 0; i < 50 && regions.status.getAttribute("data-state") !== "BLOCKED"; i++) await new Promise((r) => setTimeout(r, 20));
        const text = Object.values(regions).map((n) => n.textContent).join(" ");
        return { before, heldCount, cleared, final: regions.status.getAttribute("data-state"), after: regions.questions.querySelectorAll("[data-q-block]").length,
          leaks: ${JSON.stringify(ACC_TEXT)}.filter((s) => text.includes(s)) };
      })()`);
      if (r.before !== 2 || r.heldCount !== 1 || r.cleared !== 0 || r.final !== "BLOCKED" || r.after !== 0 || r.leaks.length) p.push(JSON.stringify(r));
      record("ST-08", r, p);
    }

    // ---------- ST-09: independent state: a revocation in tab A reaches neither another tab nor another browser context ----------
    {
      const p: string[] = [];
      const B = await make("B");
      const { browserContextId } = await bsend("Target.createBrowserContext", { disposeOnDetach: true });
      const C = await make("C", String(browserContextId));
      const prep = async (T: Tab) => {
        await T.nav(`${site.origin}/`);
        await T.settled("PENDING", 8000);
        await T.screen("intake");
        await T.ev(`document.body.removeAttribute("data-settled")`);
        await T.click(`[data-focus-key="case-exh-acc-museum"]`);
        await T.settled("PENDING");
        return T.review();
      };
      const okB = await prep(B);
      const okC = await prep(C);
      await A.nav(`${site.origin}/`);
      await A.settled("PENDING", 8000);
      await A.screen("intake");
      await A.ev(`document.body.removeAttribute("data-settled")`);
      await A.click(`[data-focus-key="case-exh-acc-museum"]`);
      await A.settled("PENDING");
      await A.review();
      await A.screen("change");
      const revoked = await A.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED");
      await sleep(800);
      const st = async (T: Tab) => ({ settled: await T.ev(`document.body.getAttribute("data-settled")`), blocks: await T.blocks("#visitor-preview [data-b5-block], [data-q-block]"), preview: await T.ev(`document.body.getAttribute("data-preview")`),
        storage: await T.ev(`(async () => ({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie, idb: indexedDB.databases ? (await indexedDB.databases()).length : null }))()`) });
      const m = { okB, okC, revoked, A: await st(A), B: await st(B), C: await st(C) };
      await B.screen("visitor");
      await B.shot("ST09_tabB_unaffected.png", "다른 탭 B: 탭 A의 권리 회수와 무관하게 자기 세션 상태(CURRENT) 유지", "#visitor-questions");
      if (!okB || !okC || !revoked) p.push("setup");
      if (m.A.settled !== "BLOCKED" || m.A.preview !== "RIGHTS_WITHHELD") p.push(`A ${JSON.stringify(m.A)}`);
      for (const k of ["B", "C"] as const) if (m[k].settled !== "CURRENT" || m[k].blocks !== 13 || m[k].preview !== "DEMO_PREVIEW") p.push(`${k} ${JSON.stringify(m[k])}`);
      for (const k of ["A", "B", "C"] as const) {
        const s = m[k].storage;
        if (s.local !== 0 || s.session !== 0 || s.cookie !== "" || (s.idb !== null && s.idb !== 0)) p.push(`${k} storage ${JSON.stringify(s)}`);
      }
      record("ST-09", m, p);
    }

    // ---------- ST-10: one changed byte in a trusted fixture: the page refuses to start and shows nothing ----------
    {
      const p: string[] = [];
      const T = await make("T");
      await T.nav(`${bad.origin}/`);
      const failed = await T.settled("LOAD_FAILED", 8000);
      const s = await T.allSinks([...ACC_TEXT, ...ARC_TEXT, "EXH-11 (fictional exhibition plan)", "ARC-01 (fictional plan record)"]);
      const m = { failed: failed === true, status: await T.text("status"), sinks: s, buttonsWired: await T.ev(`document.querySelectorAll("[data-focus-key^='case-']").length`) };
      await T.shot("ST10_tampered_fixture_fail_closed.png", "픽스처 1바이트 변조: 시작 거부, 아무것도 표시 안 함");
      if (!m.failed || s.hits.length || s.ax.length || s.blocks !== 0 || m.buttonsWired !== 0) p.push(JSON.stringify(m).slice(0, 300));
      record("ST-10", m, p);
    }

    // ---------- ST-11: 320 px and 390 px, five screens, pending, reviewed and blocked: no horizontal overflow ----------
    {
      const rows: J[] = [];
      for (const w of [320, 390]) {
        await A.width(w);
        await A.nav(`${site.origin}/`);
        await A.settled("PENDING", 8000);
        await A.screen("intake");
        await A.ev(`document.body.removeAttribute("data-settled")`);
        await A.click(`[data-focus-key="case-exh-acc-museum"]`);
        await A.settled("PENDING");
        for (const [state, go] of [["PENDING", async () => true], ["CURRENT", () => A.review()],
          ["BLOCKED", async () => { await A.screen("change"); return A.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED"); }]] as const) {
          await go();
          for (const s of ["intake", "editorial", "visitor", "change", "preview"]) {
            await A.screen(s);
            await sleep(50);
            rows.push({ width: w, state, screen: s, overflowPx: await A.ev("document.documentElement.scrollWidth - document.documentElement.clientWidth") });
          }
          if (w === 320 && state === "CURRENT") {
            await A.screen("visitor");
            await A.shot("ST11_320px_museum_visitor.png", "320px 방문자 화면 (정적 빌드)", "#visitor-questions");
          }
        }
      }
      await A.width(1280);
      record("ST-11", { rows }, rows.filter((r) => r.overflowPx > 0).map((r) => `${r.width}px ${r.state} ${r.screen} +${r.overflowPx}`));
    }

    // ---------- ST-12: whole run: no exception or console error; only same-origin GETs of static files ----------
    {
      const p: string[] = [];
      const report = tabs.map((x) => ({ tab: x.name, exceptions: x.exceptions, consoleErrors: x.consoleErrors.filter((e) => !(x.name === "T" && /404|LOAD_FAILED/.test(e))),
        methods: [...new Set(x.requests.map((r) => r.method))], foreign: x.requests.filter((r) => !r.url.startsWith(site.origin) && !r.url.startsWith(bad.origin) && r.url !== "about:blank").map((r) => r.url) }));
      const serverSaw = { methods: [...new Set([...site.log, ...bad.log].map((r) => r.method))], notFound: [...site.log, ...bad.log].filter((r) => r.status !== 200).map((r) => r.url) };
      for (const x of report) {
        if (x.exceptions.length) p.push(`${x.tab} exceptions ${x.exceptions.join(" | ").slice(0, 200)}`);
        if (x.consoleErrors.length) p.push(`${x.tab} console ${x.consoleErrors.join(" | ").slice(0, 200)}`);
        if (x.foreign.length) p.push(`${x.tab} foreign ${x.foreign.join(",")}`);
        if (x.methods.some((mm) => mm !== "GET")) p.push(`${x.tab} methods ${x.methods.join(",")}`);
      }
      if (serverSaw.methods.some((mm) => mm !== "GET")) p.push(`server methods ${serverSaw.methods.join(",")}`);
      record("ST-12", { tabs: report, serverSaw, requestsServed: site.log.length + bad.log.length }, p);
    }
  } finally {
    for (const x of tabs) x.close();
    bws?.close();
    await sleep(400);
    if (browser.exitCode === null) browser.kill();
    site.server.close();
    bad.server.close();
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        rmSync(work, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
  const all = Object.values(results);
  writeFileSync(join(OUT as string, "R1_STATIC_QA.json"), JSON.stringify({ evidenceVersion: "r1-static-qa-1", browser: product, passed: all.filter((r) => r.pass).length,
    checks: all.length, results, screenshots: shots }, null, 2) + "\n", "utf8");
  console.log(`browser ${product}; checks ${all.length}, passed ${all.filter((r) => r.pass).length}; screenshots ${shots.length}`);
  process.exitCode = all.length === 12 && all.every((r) => r.pass) ? 0 : 1;
}

await main();
