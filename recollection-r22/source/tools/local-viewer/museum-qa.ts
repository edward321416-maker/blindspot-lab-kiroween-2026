// D2-V1B (ADR-0012): focused browser check of the fictional EXH-11 / ACC-24 museum case in real headless Edge (CDP over
// Node 24 built-ins; no npm package). The same /demo page, server, chain, review gate and renderer as the ARC case.
// It walks S01-S04 with real clicks in three windows (/demo editor, a second /demo tab and /), checks every DOM text,
// attribute, input value, title and accessibility-tree name for revoked ACC-24 content, the preview API and the root page,
// the restore and reset controls, a case switch, server-sent invalidation from an independent client, a delayed answer, two
// narrow widths and same-origin traffic. It measures editor actions and automated wall times; those are browser-automation
// times, not human task times. It writes only into --out (outside the repository). Exit code 0 means all 12 checks passed.
// Run: node tools/local-viewer/museum-qa.ts --out <dir>
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startViewer } from "./server.ts";

type J = Record<string, any>;
const arg = (name: string): string | undefined => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const OUT = arg("--out");
if (OUT === undefined) {
  console.log("usage: node tools/local-viewer/museum-qa.ts --out <dir>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const EXE = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => existsSync(p));
const MUSEUM = "exh-acc-museum";
const ARC = "arc-archive-detective";
/** Protected while ACC-24 rights are revoked: ACC-24 record text and values, and the EXH-11 text that B5.2 shows only when reviewed. */
const ACC = ["ACC-24 Accession Register Entry (fictional)", "A fictional accession register entry that records object OBJ-7731 as accessioned in 1935.",
  "It does not mention any exhibition.", "ACCESSIONED", "LOAN_ONLY"];
const EXH = ["EXH-11 Lantern Gallery Exhibition Plan (fictional)", "A fictional planning memo that proposes showing object OBJ-7731 in a lantern exhibition in 1932."];
const PROTECTED = [...ACC, ...EXH];
const DRAFT = ["Does the plan record that the lantern exhibition actually opened?", "Does the plan show that the museum owned object OBJ-7731?", "Exhibition opening notice", "Gallery visitor book"];
const FORBIDDEN = ["정답입니다", "오답입니다", "역사적으로 사실입니다", "CORRECT", "INCORRECT"];
const HIDE_LIMIT_MS = 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const nowMs = () => performance.timeOrigin + performance.now();
const round = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
const results: Record<string, { pass: boolean; measured: J; problems: string[] }> = {};
const record = (id: string, measured: J, problems: string[]) => {
  results[id] = { pass: problems.length === 0, measured, problems };
  console.log(`${id} ${problems.length === 0 ? "PASS" : "FAIL"} ${problems.join(" | ")}`.slice(0, 600));
};
const shots: { file: string; sha256: string; caption: string }[] = [];
const json = (t: string): J | null => {
  try {
    return JSON.parse(t) as J;
  } catch {
    return null;
  }
};

/** Logs every change between "protected content or any question/quote block on screen" and "not on screen" (page clock). */
const observe = (list: string[]) => `(() => {
  const L = ${JSON.stringify(list)};
  const now = () => performance.timeOrigin + performance.now();
  const log = [];
  let last = null;
  const check = () => {
    const blocks = document.querySelectorAll("[data-q-block],[data-b5-block]").length;
    const text = document.body === null ? "" : document.body.textContent;
    const shown = blocks > 0 || L.some((s) => text.includes(s));
    if (shown !== last) { log.push([now(), shown ? 1 : 0, blocks]); last = shown; }
  };
  check();
  if (window.__v1bmo) window.__v1bmo.disconnect();
  window.__v1bmo = new MutationObserver(check);
  window.__v1bmo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  window.__v1blog = log;
  return log[0][1];
})()`;
/** Every DOM sink a person or an assistive technology can reach: text, every attribute, form values and the title. */
const sinks = (list: string[]) => `(() => {
  const L = ${JSON.stringify(list)};
  const hits = [];
  const text = document.body === null ? "" : document.body.textContent;
  for (const s of L) if (text.includes(s)) hits.push("text:" + s);
  for (const s of L) if (document.title.includes(s)) hits.push("title:" + s);
  for (const el of document.querySelectorAll("*")) for (const a of el.attributes) for (const s of L) if (a.value.includes(s)) hits.push(el.tagName + "@" + a.name + ":" + s);
  for (const el of document.querySelectorAll("input,textarea,select,button")) for (const s of L) if (String(el.value ?? "").includes(s)) hits.push(el.tagName + ".value:" + s);
  return { hits, blocks: document.querySelectorAll("[data-q-block],[data-b5-block]").length, state: document.getElementById("status")?.getAttribute("data-state") ?? null };
})()`;
const LIFECYCLE = `(() => { window.__v1bev = { visibilitychange: 0, focus: 0, blur: 0, pageshow: 0, freeze: 0, resume: 0 };
  if (!window.__v1bon) { window.__v1bon = true;
    for (const k of ["visibilitychange", "freeze", "resume"]) document.addEventListener(k, () => { window.__v1bev[k] += 1; }, true);
    for (const k of ["focus", "blur", "pageshow"]) window.addEventListener(k, (e) => { if (e.target === window || e.target === document) window.__v1bev[k] += 1; }, true); }
  return 1; })()`;

class Tab {
  private id = 0;
  private wait = new Map<number, (m: J) => void>();
  private loaded: () => void = () => undefined;
  paused: (e: J) => void = () => undefined;
  readonly exceptions: string[] = [];
  readonly consoleErrors: string[] = [];
  readonly requests: { at: number; url: string }[] = [];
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
      else if (m.method === "Log.entryAdded" && m.params.entry?.level === "error" && m.params.entry.source !== "network" && !/favicon/.test(String(m.params.entry.url))) {
        this.consoleErrors.push(String(m.params.entry.text));
      } else if (m.method === "Network.requestWillBeSent") this.requests.push({ at: nowMs(), url: String(m.params.request?.url) });
      else if (m.method === "Fetch.requestPaused") this.paused(m.params);
    });
  }
  static async attach(devtools: number, targetId: string, name: string): Promise<Tab> {
    const ws = new WebSocket(`ws://127.0.0.1:${devtools}/devtools/page/${targetId}`);
    await new Promise((ok) => ws.addEventListener("open", ok, { once: true }));
    const tab = new Tab(ws, name);
    for (const d of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "Accessibility.enable"]) await tab.send(d);
    await tab.send("Network.setCacheDisabled", { cacheDisabled: true });
    await tab.width(1280);
    return tab;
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
    if (r.exceptionDetails) throw new Error(`${this.name} evaluate: ${r.exceptionDetails.text} :: ${expression.slice(0, 80)}`);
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
    return this.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error(${JSON.stringify(`missing ${sel}`)});
      const t = performance.timeOrigin + performance.now(); e.click(); return t; })()`);
  }
  screen(name: string): Promise<number> {
    return this.click(`#nav-${name}`);
  }
  state(): Promise<string | null> {
    return this.ev(`document.getElementById("status")?.getAttribute("data-state") ?? null`);
  }
  blocks(selector = "[data-q-block],[data-b5-block]"): Promise<number> {
    return this.ev(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  }
  text(id: string): Promise<string> {
    return this.ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`);
  }
  log(): Promise<[number, number, number][]> {
    return this.ev("window.__v1blog ?? []");
  }
  /** Names, descriptions and values of the full accessibility tree that contain a protected string. */
  async axHits(list: string[]): Promise<string[]> {
    const { nodes } = await this.send("Accessibility.getFullAXTree");
    const hits: string[] = [];
    for (const n of nodes as J[]) for (const k of ["name", "description", "value"]) {
      const v = String(n[k]?.value ?? "");
      for (const s of list) if (v.includes(s)) hits.push(`${n.role?.value}.${k}:${s}`);
    }
    return [...new Set(hits)];
  }
  async clock(): Promise<number> {
    let best = { off: 0, rtt: Number.POSITIVE_INFINITY };
    for (let i = 0; i < 5; i++) {
      const a = nowMs();
      const p = await this.ev("performance.timeOrigin + performance.now()");
      const b = nowMs();
      if (b - a < best.rtt) best = { off: p - (a + b) / 2, rtt: b - a };
    }
    return best.off;
  }
  front(): Promise<J> {
    return this.send("Page.bringToFront");
  }
  /** Viewport screenshot; with a selector, that element is first scrolled to the top (the page is longer than the viewport). */
  async shot(file: string, caption: string, scrollTo?: string): Promise<void> {
    await this.ev(scrollTo === undefined ? "window.scrollTo(0, 0)" : `document.querySelector(${JSON.stringify(scrollTo)})?.scrollIntoView({ block: "start" })`);
    const r = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const buf = Buffer.from(r.data as string, "base64");
    writeFileSync(join(OUT as string, file), buf);
    shots.push({ file, sha256: sha(buf), caption });
  }
  close(): void {
    this.ws.close();
  }
}
const hideOf = (log: [number, number, number][], t0: number) => {
  const i = log.findIndex(([t, shown]) => shown === 0 && t >= t0 - 0.5);
  if (i < 0) return { hiddenAt: null as number | null, reshown: false };
  return { hiddenAt: log[i][0], reshown: log.slice(i + 1).some(([, shown]) => shown === 1) };
};
async function watchHide(tabs: Tab[], t0s: number[], ms = 3000) {
  for (let waited = 0; waited < ms; waited += 25) {
    const logs = await Promise.all(tabs.map((x) => x.log()));
    if (logs.every((l, i) => hideOf(l, t0s[i]).hiddenAt !== null)) break;
    await sleep(25);
  }
  await sleep(400);
  return Promise.all(tabs.map(async (x, i) => hideOf(await x.log(), t0s[i])));
}

async function main(): Promise<void> {
  if (EXE === undefined) {
    console.log("UI_NOT_TESTED: Edge not found");
    process.exit(2);
  }
  const viewer = await startViewer();
  const origin = viewer.origin;
  const call = (method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> =>
    new Promise((ok, fail) => {
      const req = request({ host: "127.0.0.1", port: viewer.port, method, path, setHost: false, agent: false, headers: { Host: `127.0.0.1:${viewer.port}`, ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", fail);
      if (body !== undefined) req.write(body);
      req.end();
    });
  const token = /<meta name="d2-csrf" content="([0-9a-f]{64})">/.exec((await call("GET", "/demo")).text)?.[1] ?? "";
  const api = { Origin: origin, "Content-Type": "application/json", "X-ReCollection-CSRF": token };
  /** A change by another client of the server (not a browser tab). */
  const external = async (action: string, extra: J = {}) => {
    const r = await call("POST", "/api/demo", JSON.stringify({ action, ...extra }), api);
    return { status: r.status, json: json(r.text) };
  };
  const review = async () => {
    const s = await external("STATE");
    return external("DEMO_MARK_REVIEWED", { draftsDigest: s.json?.draftsDigest });
  };

  const profile = mkdtempSync(join(tmpdir(), "d2v1b-museum-profile-"));
  const browser = spawn(EXE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability", "--no-pings",
    "--disable-client-side-phishing-detection", "--metrics-recording-only", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"], { stdio: "ignore", windowsHide: true });
  const tabs: Tab[] = [];
  let product = "";
  let bws: WebSocket | null = null;
  const timings: J = {};
  try {
    let devtools = 0;
    for (let i = 0; i < 100 && devtools === 0; i++) {
      await sleep(100);
      try {
        const f = join(profile, "DevToolsActivePort");
        if (existsSync(f)) devtools = Number(readFileSync(f, "utf8").split(/\r?\n/)[0]) || 0;
      } catch {
        // the browser is still writing the file; retry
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
    const make = async (name: string) => {
      const { targetId } = await bsend("Target.createTarget", { url: "about:blank", newWindow: true });
      const x = await Tab.attach(devtools, String(targetId), name);
      await x.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      tabs.push(x);
      return x;
    };
    const A = await make("A");
    const B = await make("B");
    const R = await make("R");
    await external("RESET");
    await A.nav(`${origin}/demo`);
    await A.waitFor(`document.body.getAttribute("data-settled") === "PENDING"`);

    // ---------- V1B-01 S01: select the museum case and read its records, fields, locators and rights ----------
    {
      const t0 = await A.click(`[data-focus-key="case-${MUSEUM}"]`);
      const ok = await A.waitFor(`document.getElementById("intake-cards").textContent.includes("EXH-11 (fictional exhibition plan)") && document.body.getAttribute("data-settled") === "PENDING"`);
      const t1 = await A.ev("performance.timeOrigin + performance.now()");
      const intake = await A.text("intake-cards");
      const m = { selected: ok === true, selectMs: round(t1 - t0), state: await A.state(), questionBlocks: await A.blocks("[data-q-block]"), quoteBlocks: await A.blocks("[data-b5-block]"),
        intakeHas: Object.fromEntries(["EXH-11 (fictional exhibition plan)", "ACC-24 (fictional accession register)", "EXHIBITION_PLAN", "ACCESSION_REGISTER", "PROPOSED", "ACCESSIONED",
          "clm:exh11-status [0–8]", "clm:acc24-status [0–11]", "텍스트 권리 DEMO_OWNED", "EXH-11 전시 계획서 · ACC-24 입수 등록부 (가상 박물관 기록)"].map((s) => [s, intake.includes(s)])) };
      timings.selectCaseMs = m.selectMs;
      await A.shot("V1B_01_S01_intake_museum_case.png", "S01 자료 확인: EXH-11 전시 계획서 · ACC-24 입수 등록부 사례 선택 직후 (검토 전 PENDING)");
      const p: string[] = [];
      if (!m.selected || m.state !== "PENDING" || m.questionBlocks !== 0 || m.quoteBlocks !== 11) p.push(`state ${JSON.stringify(m)}`);
      for (const [s, v] of Object.entries(m.intakeHas)) if (!v) p.push(`intake lacks ${s}`);
      record("V1B-01", m, p);
    }

    // ---------- V1B-02 S02: demo editorial review of the two questions (authorship shown, draft spec blocked) ----------
    {
      const t0 = await A.screen("editorial");
      const ed = await A.text("editorial-body");
      await A.shot("V1B_02a_S02_editorial_drafts.png", "S02 데모 편집 검토: 고정 편집 템플릿 원고 두 개, 출처(DEVELOPER_SESSION_EDITORIAL_TEMPLATE), 비검토 초안 spec은 B5.2 NEEDS_REVIEW");
      await A.click(`[data-focus-key="review"]`);
      const ok = await A.waitFor(`document.body.getAttribute("data-settled") === "CURRENT"`);
      const t1 = await A.ev("performance.timeOrigin + performance.now()");
      const m = { reviewed: ok === true, constructMs: round(t1 - t0), editorActions: 2, state: await A.state(), questionBlocks: await A.blocks("[data-q-block]"),
        editorialHas: Object.fromEntries(["DEVELOPER_SESSION_EDITORIAL_TEMPLATE", "런타임 모델 생성 아님", "D2_V1B_EXHIBITION_ACCESSION", "NEEDS_REVIEW",
          "전시 계획서(EXH-11)에 적힌 전시 상태만으로", "물품 OBJ-7731이 박물관에 들어왔다는 근거로"].map((s) => [s, ed.includes(s)])),
        draftStrings: DRAFT.filter((s) => ed.includes(s)) };
      timings.reviewFromEditorialMs = m.constructMs;
      await A.shot("V1B_02b_S02_reviewed_current.png", "S02 데모 검토 표시 뒤: CURRENT, 데모 영수증 두 개 유효", "#editorial-body");
      const p: string[] = [];
      if (!m.reviewed || m.questionBlocks !== 2) p.push(`state ${JSON.stringify(m)}`);
      for (const [s, v] of Object.entries(m.editorialHas)) if (!v) p.push(`editorial lacks ${s}`);
      if (m.draftStrings.length) p.push(`draft strings shown ${m.draftStrings.join(",")}`);
      record("V1B-02", m, p);
    }

    // ---------- V1B-03 S03: the visitor reads the evidence, answers both questions, neutral feedback only ----------
    {
      await A.screen("visitor");
      const q = await A.text("visitor-questions");
      await A.shot("V1B_03a_S03_visitor_questions.png", "S03 방문자 탐험: 원천 인용(B5.2)과 데모 검토된 질문 두 개", "#visitor-questions");
      const t0 = await A.click("#Q1-evidence-0");
      await A.click("#Q1-choice-2");
      await A.click(`[data-focus-key="submit-Q1"]`);
      await A.waitFor(`document.getElementById("visitor-questions").textContent.includes("선택한 근거를 기록했습니다: Q1-C")`);
      await A.click("#Q2-evidence-1");
      await A.click("#Q2-choice-0");
      await A.click(`[data-focus-key="submit-Q2"]`);
      const done = await A.waitFor(`document.getElementById("visitor-questions").textContent.includes("두 질문을 탐험했습니다")`);
      const t1 = await A.ev("performance.timeOrigin + performance.now()");
      const after = await A.ev(`document.body.textContent`);
      const trace = await A.text("visitor-trace");
      const m = { completed: done === true, visitorActions: 6, visitorMs: round(t1 - t0), questionHas: ["PROPOSED", "ACCESSIONED", "EXH-11 전시 계획서 · exhibitionStatus 항목"].filter((s) => q.includes(s)),
        forbidden: FORBIDDEN.filter((s) => after.includes(s)), draft: DRAFT.filter((s) => after.includes(s)),
        traceHas: ["Q1-C", "Q2-A", "ACC-24 입수 등록부 · accessionStatus 항목"].filter((s) => trace.includes(s)) };
      await A.shot("V1B_03b_S03_visitor_completed.png", "S03 두 질문 답한 뒤: 중립 확인 문구와 원천→질문→선택→검토 추적만 표시", "#visitor-questions .completion");
      const p: string[] = [];
      if (!m.completed || m.questionHas.length !== 3 || m.traceHas.length !== 3) p.push(`flow ${JSON.stringify(m)}`);
      if (m.forbidden.length || m.draft.length) p.push(`judgement or draft text ${JSON.stringify(m)}`);
      record("V1B-03", m, p);
    }

    // ---------- V1B-04 S04: material ACC-24 accession-status change; both receipts stale; re-review binds the new value ----------
    {
      await A.screen("change");
      const t0 = await A.click(`[data-focus-key="act-SET_LEDGER_IN_SERVICE"]`);
      const stale = await A.waitFor(`document.body.getAttribute("data-settled") === "STALE"`);
      const tStale = await A.ev("performance.timeOrigin + performance.now()");
      const change = await A.text("change-body");
      const editorialAfter = await A.text("editorial-body");
      const m: J = { stale: stale === true, staleMs: round(tStale - t0), questionBlocks: await A.blocks("[data-q-block]"), quoteBlocks: await A.blocks("[data-b5-block]"),
        changeHas: ["ACC-24 (fictional accession register) · accessionStatus", "SOURCE_FIELD · 내용 바뀜", "BLOCKED"].filter((s) => change.includes(s)),
        q1Reasons: /Q1 원고[\s\S]*?데모 영수증 무효: ([A-Z_, ]+?)(?=Q2 원고)/.exec(editorialAfter)?.[1] ?? null,
        q2Reasons: /Q2 원고[\s\S]*?데모 영수증 무효: ([A-Z_, ]+?)(?=두 질문 데모 검토|$)/.exec(editorialAfter)?.[1] ?? null,
        intakeLoanOnly: (await A.text("intake-cards")).includes("LOAN_ONLY") };
      await A.shot("V1B_04a_S04_source_changed_stale.png", "S04 ACC-24 accessionStatus ACCESSIONED→LOAN_ONLY: 두 영수증 무효(STALE), 질문 0개", "#change-body");
      const t1 = await A.screen("editorial");
      await A.click(`[data-focus-key="review"]`);
      const cur = await A.waitFor(`document.body.getAttribute("data-settled") === "CURRENT"`);
      const t2 = await A.ev("performance.timeOrigin + performance.now()");
      await A.screen("visitor");
      const q = await A.text("visitor-questions");
      m.reReviewed = cur === true;
      m.reReviewActions = 2;
      m.reReviewMs = round(t2 - t1);
      m.q2ShowsNewValue = q.includes("입수 등록부의 accessionStatus 값은 LOAN_ONLY이다");
      m.q1Unchanged = q.includes("계획서의 exhibitionStatus 값은 PROPOSED이다");
      timings.sourceChangeToStaleMs = m.staleMs;
      timings.reReviewMs = m.reReviewMs;
      await A.shot("V1B_04b_S04_rereviewed_new_value.png", "S04 다시 데모 검토 뒤: Q2 선택지가 새 값 LOAN_ONLY에 묶임", "[data-q-block=\"Q2\"]");
      await A.screen("change");
      await A.click(`[data-focus-key="act-SET_LEDGER_NOT_RECORDED"]`);
      await A.waitFor(`document.body.getAttribute("data-settled") === "STALE"`);
      await A.screen("editorial");
      await A.click(`[data-focus-key="review"]`);
      m.backToOriginal = (await A.waitFor(`document.body.getAttribute("data-settled") === "CURRENT"`)) === true;
      const p: string[] = [];
      if (!m.stale || m.questionBlocks !== 0 || m.quoteBlocks !== 0 || m.changeHas.length !== 3 || !m.intakeLoanOnly) p.push(`stale ${JSON.stringify(m)}`);
      if (!String(m.q1Reasons).includes("SOURCE_CHANGED") || !String(m.q2Reasons).includes("SOURCE_CHANGED")) p.push(`reasons ${m.q1Reasons} / ${m.q2Reasons}`);
      if (!m.reReviewed || !m.q2ShowsNewValue || !m.q1Unchanged || !m.backToOriginal) p.push(`re-review ${JSON.stringify(m)}`);
      record("V1B-04", m, p);
    }

    // ---------- V1B-05 S04: ACC-24 rights revocation in tab A; tab B (/demo) and tab R (/) clear; every DOM and AX sink is clean ----------
    {
      await A.screen("visitor");
      await B.nav(`${origin}/demo`);
      const okB = await B.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`);
      await B.screen("visitor");
      await R.nav(`${origin}/`);
      const okR = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`);
      const before = { B: await B.ev(sinks(PROTECTED)), R: await R.blocks("[data-b5-block]") };
      const [oB, oR] = [await B.clock(), await R.clock()];
      await B.ev(observe(PROTECTED));
      await R.ev(observe([]));
      await A.screen("change");
      const tA = await A.click(`[data-focus-key="act-REVOKE_RIGHTS"]`);
      const oA = await A.clock();
      const t0 = tA - oA;
      await A.waitFor(`document.body.getAttribute("data-settled") === "BLOCKED"`);
      const [hb, hr] = await watchHide([B, R], [t0 + oB, t0 + oR]);
      await R.waitFor(`document.getElementById("status")?.getAttribute("data-state") === "RIGHTS_WITHHELD"`, 3000);
      await A.screen("visitor");
      const sinkReport: J = {};
      for (const [k, x] of [["A", A], ["B", B], ["R", R]] as const) sinkReport[k] = { ...(await x.ev(sinks(PROTECTED))), ax: await x.axHits(PROTECTED) };
      const m = { setup: { B: okB === true, R: okR === true, protectedOnBBefore: before.B.hits.length, rootBlocksBefore: before.R },
        hideMs: { B: hb.hiddenAt === null ? null : round(hb.hiddenAt - oB - t0), R: hr.hiddenAt === null ? null : round(hr.hiddenAt - oR - t0) },
        reshown: { B: hb.reshown, R: hr.reshown }, sinks: sinkReport };
      timings.revokeHideMs = m.hideMs;
      await A.shot("V1B_05a_S04_revoked_visitor_tabA.png", "S04 ACC-24 권리 회수 직후 탭 A 방문자 화면: 인용·질문 0개 (BLOCKED)", "#visitor-questions");
      await B.shot("V1B_05b_S04_revoked_tabB.png", "S04 같은 브라우저의 다른 /demo 탭 B: 회수 즉시 지워짐", "#visitor-questions");
      await R.shot("V1B_05c_S04_revoked_root_tabR.png", "S04 루트(/) 탭 R: 권리 보류 화면으로 바뀜 (보수적 전역 보류)");
      const p: string[] = [];
      if (!m.setup.B || !m.setup.R || m.setup.protectedOnBBefore === 0) p.push(`setup ${JSON.stringify(m.setup)}`);
      for (const k of ["B", "R"] as const) if (m.hideMs[k] === null || (m.hideMs[k] as number) > HIDE_LIMIT_MS || m.reshown[k]) p.push(`${k} hide ${m.hideMs[k]} reshown ${m.reshown[k]}`);
      for (const [k, r] of Object.entries(sinkReport)) {
        if (r.hits.length || r.ax.length || r.blocks !== 0) p.push(`${k} sinks ${JSON.stringify(r).slice(0, 200)}`);
      }
      if (sinkReport.A.state !== "BLOCKED" || sinkReport.R.state !== "RIGHTS_WITHHELD") p.push(`states ${sinkReport.A.state}/${sinkReport.R.state}`);
      record("V1B-05", m, p);
    }

    // ---------- V1B-06 S04: while revoked, /api/preview and / withhold; the editor keeps restore and reset; review is refused ----------
    {
      const r = await A.ev(`(async () => {
        const t = document.querySelector('meta[name="d2-csrf"]').getAttribute("content");
        const pv = await fetch("/api/preview", { method: "POST", headers: { "Content-Type": "application/json", "X-ReCollection-CSRF": t }, body: JSON.stringify({ scenarioId: "BASELINE_QUOTE" }) });
        const root = await fetch("/");
        const rv = await fetch("/api/demo", { method: "POST", headers: { "Content-Type": "application/json", "X-ReCollection-CSRF": t }, body: JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: "0".repeat(64) }) });
        return { preview: { status: pv.status, text: await pv.text() }, root: { status: root.status, text: await root.text() }, review: { status: rv.status, text: await rv.text() } };
      })()`);
      const controls = await A.ev(`["REVOKE_RIGHTS", "RESTORE_RIGHTS", "RESET"].map((a) => { const b = document.querySelector('[data-action="' + a + '"]'); return [a, b !== null && !b.disabled, b?.textContent ?? null]; })`);
      const m = { preview: { status: r.preview.status, error: json(r.preview.text)?.error ?? null, leaks: PROTECTED.filter((s) => r.preview.text.includes(s)) },
        root: { status: r.root.status, held: r.root.text.includes('data-state="RIGHTS_WITHHELD"'), leaks: [...PROTECTED, "ACC-24"].filter((s) => r.root.text.includes(s)) },
        review: { status: r.review.status, error: json(r.review.text)?.error ?? null, leaks: PROTECTED.filter((s) => r.review.text.includes(s)) }, controls };
      await A.screen("change");
      await A.shot("V1B_06_S04_revoked_editor_controls.png", "S04 회수 중 편집자 화면: 권리 복원·처음으로 버튼은 그대로 사용 가능 (DEMO_ONLY)");
      const p: string[] = [];
      if (m.preview.status !== 409 || m.preview.error !== "RIGHTS_WITHHELD" || m.preview.leaks.length) p.push(`preview ${JSON.stringify(m.preview)}`);
      if (m.root.status !== 409 || !m.root.held || m.root.leaks.length) p.push(`root ${JSON.stringify(m.root)}`);
      if (m.review.status !== 409 || m.review.leaks.length) p.push(`review ${JSON.stringify(m.review)}`);
      if (!controls.every((c: [string, boolean]) => c[1])) p.push(`controls ${JSON.stringify(controls)}`);
      record("V1B-06", m, p);
    }

    // ---------- V1B-07 S04: restoring rights does not reactivate the old approval; a new review is needed; / returns after it ----------
    {
      await A.click(`[data-focus-key="act-RESTORE_RIGHTS"]`);
      const stale = await A.waitFor(`document.body.getAttribute("data-settled") === "STALE"`);
      const afterRestore = { state: await A.state(), questionBlocks: await A.blocks("[data-q-block]"), quoteBlocks: await A.blocks("[data-b5-block]"),
        b5: /B5\.2 결과(NEEDS_REVIEW · [A-Z_, ]+)/.exec(await A.text("change-body"))?.[1] ?? null };
      await R.nav(`${origin}/`);
      const rootAfterRestore = await R.state();
      await A.shot("V1B_07a_S04_restored_needs_review.png", "S04 권리 복원 뒤: 이전 검토는 되살아나지 않음 (STALE, 질문 0개, B5.2 RIGHTS_RESTORED_PENDING_REVIEW)", "#change-body");
      await A.screen("editorial");
      await A.click(`[data-focus-key="review"]`);
      const cur = await A.waitFor(`document.body.getAttribute("data-settled") === "CURRENT"`);
      // The withheld page has no script, so it is loaded again to see whether / is back.
      await R.nav(`${origin}/`);
      const rootBack = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`, 4000);
      await A.screen("visitor");
      const m = { stale: stale === true, afterRestore, rootAfterRestore, reReviewed: cur === true, questionBlocks: await A.blocks("[data-q-block]"), rootBack: rootBack === true };
      await A.shot("V1B_07b_S04_new_review_current.png", "S04 새 데모 검토 뒤: 질문 두 개 다시 표시", "#visitor-questions");
      await R.shot("V1B_07c_root_after_new_review.png", "새 데모 검토 뒤 루트(/): 보류 해제");
      const p: string[] = [];
      if (!m.stale || afterRestore.questionBlocks !== 0 || afterRestore.quoteBlocks !== 0 || !String(afterRestore.b5).includes("RIGHTS_RESTORED_PENDING_REVIEW")) p.push(`restore ${JSON.stringify(afterRestore)}`);
      if (rootAfterRestore !== "RIGHTS_WITHHELD") p.push(`root after restore ${rootAfterRestore}`);
      if (!m.reReviewed || m.questionBlocks !== 2 || !m.rootBack) p.push(`re-review ${JSON.stringify(m)}`);
      record("V1B-07", m, p);
    }

    // ---------- V1B-08 B09: an independent client revokes; visible, focused /demo tabs and / clear with no lifecycle event ----------
    {
      const cycles: J[] = [];
      for (let i = 0; i < 3; i++) {
        await B.nav(`${origin}/demo`);
        const okB = await B.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`);
        await B.screen("visitor");
        await A.screen("visitor");
        const okA = await A.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`, 3000);
        await R.nav(`${origin}/`);
        const okR = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`);
        for (const x of [A, B, R]) await x.ev(LIFECYCLE);
        await A.ev(observe(PROTECTED));
        await B.ev(observe(PROTECTED));
        await R.ev(observe([]));
        const [oA, oB, oR] = [await A.clock(), await B.clock(), await R.clock()];
        const t0 = nowMs();
        const rv = await external("REVOKE_RIGHTS");
        const [ha, hb, hr] = await watchHide([A, B, R], [t0 + oA, t0 + oB, t0 + oR]);
        const life = { A: await A.ev("window.__v1bev"), B: await B.ev("window.__v1bev"), R: await R.ev("window.__v1bev") };
        cycles.push({ cycle: i + 1, ready: okA === true && okB === true && okR === true, revokeStatus: rv.status,
          hideMs: { A: ha.hiddenAt === null ? null : round(ha.hiddenAt - oA - t0), B: hb.hiddenAt === null ? null : round(hb.hiddenAt - oB - t0), R: hr.hiddenAt === null ? null : round(hr.hiddenAt - oR - t0) },
          reshown: { A: ha.reshown, B: hb.reshown, R: hr.reshown }, lifecycle: life });
        if (i === 0) await B.shot("V1B_08_B09_external_revoke_tabB.png", "B09: 독립 HTTP 클라이언트가 ACC-24 권리 회수 → 보이는 /demo 탭이 즉시 지워짐");
        await external("RESTORE_RIGHTS");
        await review();
      }
      const p: string[] = [];
      for (const c of cycles) {
        if (!c.ready || c.revokeStatus !== 200) p.push(`cycle ${c.cycle} setup`);
        for (const k of ["A", "B", "R"]) {
          if (c.hideMs[k] === null || c.hideMs[k] > HIDE_LIMIT_MS || c.reshown[k]) p.push(`cycle ${c.cycle} ${k} ${c.hideMs[k]} ${c.reshown[k]}`);
          const l = c.lifecycle[k];
          if (["visibilitychange", "focus", "pageshow", "resume"].some((e) => l[e] !== 0)) p.push(`cycle ${c.cycle} ${k} lifecycle ${JSON.stringify(l)}`);
        }
      }
      timings.externalRevokeHideMs = cycles.map((c) => c.hideMs);
      record("V1B-08", { cycles }, p);
    }

    // ---------- V1B-09: a delayed answer computed before the revocation is never painted (pending visitor choice and pending STATE) ----------
    {
      const variants: J[] = [];
      for (const kind of ["choice", "state"] as const) {
        await B.nav(`${origin}/demo`);
        const ready = await B.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`);
        await B.screen("visitor");
        let held: J | null = null;
        B.paused = (e) => {
          if (held === null) held = e;
          else void B.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => undefined);
        };
        await B.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/demo", requestStage: "Response" }] });
        await B.ev(observe(PROTECTED));
        if (kind === "choice") {
          await B.click("#Q2-evidence-1");
          await B.click("#Q2-choice-0");
          await B.click(`[data-focus-key="submit-Q2"]`);
        } else {
          await B.screen("change");
          await B.click(`[data-focus-key="act-STATE"]`);
        }
        for (let i = 0; i < 120 && held === null; i++) await sleep(25);
        const oB = await B.clock();
        const t = nowMs();
        await external("REVOKE_RIGHTS");
        await sleep(600);
        const tRelease = nowMs();
        if (held !== null) await B.send("Fetch.continueRequest", { requestId: (held as J).requestId }).catch(() => undefined);
        await sleep(1200);
        B.paused = () => undefined;
        await B.send("Fetch.disable");
        const log = await B.log();
        await B.screen("visitor");
        variants.push({ kind, ready: ready === true, heldAnswer: held !== null, hiddenAfterRevoke: hideOf(log, t + oB).hiddenAt !== null || log[log.length - 1]?.[1] === 0,
          shownAfterRelease: log.filter(([at, s]) => at >= tRelease + oB && s === 1).length, final: { state: await B.state(), sinks: await B.ev(sinks(PROTECTED)) } });
        if (kind === "choice") await B.shot("V1B_09_delayed_answer_not_painted.png", "지연 응답: 회수 전에 계산된 방문자 선택 응답을 회수 뒤에 풀어 줌 → 다시 그려지지 않음", "#visitor-questions");
        await external("RESTORE_RIGHTS");
        await review();
      }
      const p: string[] = [];
      for (const v of variants) {
        if (!v.ready || !v.heldAnswer) p.push(`${v.kind} setup ${v.ready} ${v.heldAnswer}`);
        if (v.shownAfterRelease !== 0 || v.final.state !== "BLOCKED" || v.final.sinks.hits.length || v.final.sinks.blocks !== 0) p.push(`${v.kind} late ${JSON.stringify(v).slice(0, 300)}`);
      }
      record("V1B-09", { variants }, p);
    }

    // ---------- V1B-10: case switch keeps the museum revocation; the hold follows every case; RESET of that case ends it ----------
    {
      await external("REVOKE_RIGHTS");
      await A.nav(`${origin}/demo`);
      await A.waitFor(`document.body.getAttribute("data-settled") === "BLOCKED"`);
      await A.click(`[data-focus-key="case-${ARC}"]`);
      const arc = await A.waitFor(`document.getElementById("intake-cards").textContent.includes("ARC-01 (fictional plan record)") && document.body.getAttribute("data-settled") !== null`);
      await A.waitFor(`["PENDING", "CURRENT"].includes(document.body.getAttribute("data-settled"))`);
      const arcView = { state: await A.state(), quoteBlocks: await A.blocks("[data-b5-block]"), protected: (await A.ev(sinks(ACC))).hits,
        heldLabel: (await A.text("intake-cards")).includes("(권리 보류 중)") };
      await R.nav(`${origin}/`);
      const rootWhileOther = await R.state();
      await A.shot("V1B_10a_case_switch_arc_while_museum_held.png", "사례 전환: ARC 사례 화면 (박물관 사례는 권리 보류 중으로 표시), 루트는 계속 보류");
      await A.click(`[data-focus-key="case-${MUSEUM}"]`);
      const back = await A.waitFor(`document.body.getAttribute("data-settled") === "BLOCKED"`);
      await A.screen("change");
      await A.click(`[data-focus-key="act-RESET"]`);
      const reset = await A.waitFor(`document.body.getAttribute("data-settled") === "PENDING"`);
      await R.nav(`${origin}/`);
      const rootAfterReset = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`, 4000);
      const m = { arcShown: arc !== null, arcView, rootWhileOther, museumStillBlocked: back === true, reset: reset === true, rootAfterReset: rootAfterReset === true };
      await A.shot("V1B_10b_museum_reset_by_editor.png", "편집자 '이 사례 처음으로': 박물관 사례 초기 상태(PENDING), 보류 해제");
      const p: string[] = [];
      if (!m.arcShown || arcView.quoteBlocks !== 11 || arcView.protected.length || !arcView.heldLabel) p.push(`arc ${JSON.stringify(m.arcView)}`);
      if (rootWhileOther !== "RIGHTS_WITHHELD") p.push(`root while museum held ${rootWhileOther}`);
      if (!m.museumStillBlocked || !m.reset || !m.rootAfterReset) p.push(`switch back ${JSON.stringify(m)}`);
      record("V1B-10", m, p);
    }

    // ---------- V1B-11: 320 px and 390 px, museum case pending, reviewed and blocked: no horizontal overflow on any screen ----------
    {
      const rows: J[] = [];
      const overflow = `(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)()`;
      for (const [label, prep] of [["PENDING", async () => { await external("RESET"); }], ["CURRENT", async () => { await review(); }], ["BLOCKED", async () => { await external("REVOKE_RIGHTS"); }]] as const) {
        await prep();
        for (const w of [320, 390]) {
          await A.width(w);
          await A.nav(`${origin}/demo`);
          await A.waitFor(`document.body.getAttribute("data-settled") === ${JSON.stringify(label)}`);
          for (const s of ["intake", "editorial", "visitor", "change"]) {
            await A.screen(s);
            await sleep(60);
            rows.push({ state: label, width: w, screen: s, overflowPx: await A.ev(overflow) });
          }
          if (w === 320 && label === "CURRENT") {
            await A.screen("visitor");
            await A.shot("V1B_11_320px_visitor_current.png", "320px 방문자 화면 (CURRENT)", "#visitor-questions");
          }
        }
      }
      await A.width(1280);
      await external("RESET");
      const p = rows.filter((r) => r.overflowPx > 0).map((r) => `${r.state} ${r.width}px ${r.screen} +${r.overflowPx}`);
      record("V1B-11", { rows }, p);
    }

    // ---------- V1B-12: the whole run: no exception, no console error, same-origin requests only ----------
    {
      const tabReport = tabs.map((x) => ({ tab: x.name, exceptions: x.exceptions, consoleErrors: x.consoleErrors,
        requests: [...new Set(x.requests.map((r) => r.url.replace(origin, "<origin>").replace(/tab=[0-9a-f]{32}/, "tab=<id>")))] }));
      const p: string[] = [];
      for (const x of tabReport) {
        if (x.exceptions.length) p.push(`${x.tab} exceptions ${x.exceptions.join(" | ")}`);
        if (x.consoleErrors.length) p.push(`${x.tab} console ${x.consoleErrors.join(" | ")}`.slice(0, 300));
        const other = x.requests.filter((u) => !u.startsWith("<origin>") && u !== "about:blank");
        if (other.length) p.push(`${x.tab} foreign ${other.join(",")}`);
      }
      record("V1B-12", { tabs: tabReport }, p);
    }
  } finally {
    for (const x of tabs) x.close();
    bws?.close();
    await sleep(400);
    if (browser.exitCode === null) browser.kill();
    await viewer.close();
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
  const all = Object.values(results);
  const evidence = { evidenceVersion: "d2-v1b-museum-qa-1", tool: "tools/local-viewer/museum-qa.ts (CDP over Node 24 built-ins; no npm package)", browser: product,
    hideLimitMs: HIDE_LIMIT_MS, timingsAreAutomation: true, timings, passed: all.filter((r) => r.pass).length, checks: all.length, results, screenshots: shots };
  writeFileSync(join(OUT as string, "D2_V1B_MUSEUM_QA.json"), JSON.stringify(evidence, null, 2) + "\n", "utf8");
  console.log(`browser ${product}; checks ${all.length}, passed ${all.filter((r) => r.pass).length}; screenshots ${shots.length}`);
  process.exitCode = all.length === 12 && all.every((r) => r.pass) ? 0 : 1;
}

await main();
