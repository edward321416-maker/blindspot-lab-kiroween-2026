// DEV1 G1 patch A (ADR-0010): focused browser check of the rights hold and of cross-tab invalidation, in real headless Edge
// with several tabs of one loopback server (CDP over Node 24 built-ins; no npm package). It measures how long revoked ARC-02
// content stays on screen in other tabs after a revocation, and checks the withheld D2-V0 page, foreground revalidation,
// rejection of a stale answer and fail-closed behaviour. It writes only into --out (outside the repository) and never into
// reports/. Exit code 0 means every non-INFO check passed.
// Run: node tools/local-viewer/rights-qa.ts --out <dir> [--cycles 10]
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
  console.log("usage: node tools/local-viewer/rights-qa.ts --out <dir> [--cycles N]");
  process.exit(2);
}
const CYCLES = Number(arg("--cycles") ?? "10");
mkdirSync(OUT, { recursive: true });
const EXE = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => existsSync(p));
/** ARC-02 record content: the title and both summary sentences. Question and quote blocks are counted separately. */
const LEDGER = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service."];
const HIDE_LIMIT_MS = 1000;
const WATCH_MS = 3000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const results: Record<string, { pass: boolean; info: boolean; measured: J; problems: string[] }> = {};
const record = (id: string, measured: J, problems: string[], info = false) => {
  results[id] = { pass: problems.length === 0, info, measured, problems };
  console.log(`${id} ${info ? "INFO" : problems.length === 0 ? "PASS" : "FAIL"} ${problems.join(" | ")}`);
};
const shots: { file: string; sha256: string; caption: string }[] = [];
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 10) / 10;
  return s.length === 0 ? null : { n: s.length, min: r(s[0]), median: r(s[Math.floor((s.length - 1) / 2)]), max: r(s[s.length - 1]) };
};

const OBSERVE = `(() => {
  const L = ${JSON.stringify(LEDGER)};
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
  if (window.__g1mo) window.__g1mo.disconnect();
  window.__g1mo = new MutationObserver(check);
  window.__g1mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  window.__g1log = log;
  return log[0][1];
})()`;

class Tab {
  private id = 0;
  private wait = new Map<number, (m: J) => void>();
  private loaded: () => void = () => undefined;
  private paused: (e: J) => void = () => undefined;
  readonly exceptions: string[] = [];
  readonly consoleErrors: string[] = [];
  readonly networkErrors: string[] = [];
  readonly requests: string[] = [];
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
      else if (m.method === "Log.entryAdded" && m.params.entry?.level === "error" && !/favicon/.test(String(m.params.entry.url))) {
        (m.params.entry.source === "network" ? this.networkErrors : this.consoleErrors).push(String(m.params.entry.text));
      } else if (m.method === "Network.requestWillBeSent") this.requests.push(String(m.params.request?.url));
      else if (m.method === "Fetch.requestPaused") this.paused(m.params);
    });
  }
  static async open(devtools: number, name: string): Promise<Tab> {
    const t = (await (await fetch(`http://127.0.0.1:${devtools}/json/new?about:blank`, { method: "PUT" })).json()) as J;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((ok) => ws.addEventListener("open", ok, { once: true }));
    const tab = new Tab(ws, name);
    for (const d of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"]) await tab.send(d);
    await tab.send("Network.setCacheDisabled", { cacheDisabled: true });
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    return tab;
  }
  send(method: string, params: J = {}): Promise<J> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.wait.set(id, (m) => (m.error ? fail(new Error(`${this.name} ${method}: ${m.error.message}`)) : ok(m.result))));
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
  async waitFor(expression: string, ms = 8000): Promise<any> {
    for (let t = 0; t < ms; t += 25) {
      const v = await this.ev(expression);
      if (v) return v;
      await sleep(25);
    }
    return null;
  }
  /** Programmatic click (works in a background tab too); returns the page clock just before the click. */
  clickAt(sel: string): Promise<number> {
    return this.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error(${JSON.stringify(`missing ${sel}`)});
      const t = performance.timeOrigin + performance.now(); e.click(); return t; })()`);
  }
  async act(sel: string, settledTo?: string): Promise<string | null> {
    await this.ev(`document.body.removeAttribute("data-settled")`);
    await this.clickAt(sel);
    const want = settledTo === undefined ? "" : ` === ${JSON.stringify(settledTo)}`;
    return this.waitFor(`document.body.getAttribute("data-settled")${want} ? document.body.getAttribute("data-settled") : null`);
  }
  blocks(): Promise<number> {
    return this.ev(`document.querySelectorAll("[data-q-block],[data-b5-block]").length`);
  }
  observe(): Promise<number> {
    return this.ev(OBSERVE);
  }
  log(): Promise<[number, number, number][]> {
    return this.ev("window.__g1log ?? []");
  }
  front(): Promise<J> {
    return this.send("Page.bringToFront");
  }
  now(): Promise<number> {
    return this.ev("performance.timeOrigin + performance.now()");
  }
  async shot(file: string, caption: string): Promise<void> {
    const r = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const buf = Buffer.from(r.data as string, "base64");
    writeFileSync(join(OUT as string, file), buf);
    shots.push({ file, sha256: sha(buf), caption });
  }
  /** Hold the first /api/demo response of this tab at the network layer; later ones continue at once. */
  async holdFirstDemoResponse(): Promise<{ held: () => J | null; release: () => Promise<void>; off: () => Promise<void> }> {
    let held: J | null = null;
    this.paused = (e) => {
      if (held === null) held = e;
      else void this.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => undefined);
    };
    await this.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/demo", requestStage: "Response" }] });
    return {
      held: () => held,
      release: async () => {
        if (held !== null) await this.send("Fetch.continueRequest", { requestId: held.requestId }).catch(() => undefined);
      },
      off: async () => {
        this.paused = () => undefined;
        await this.send("Fetch.disable");
      },
    };
  }
  close(): void {
    this.ws.close();
  }
}

/** First moment the tab showed no revoked content at or after t0, whether it showed it again afterwards. */
function hideOf(log: [number, number, number][], t0: number): { hiddenAt: number | null; reshown: boolean } {
  const i = log.findIndex(([t, shown]) => shown === 0 && t >= t0 - 0.5);
  if (i < 0) return { hiddenAt: null, reshown: false };
  return { hiddenAt: log[i][0], reshown: log.slice(i + 1).some(([, shown]) => shown === 1) };
}
async function watchHide(tabs: Tab[], t0: number, ms = WATCH_MS): Promise<{ hiddenAt: number | null; reshown: boolean }[]> {
  for (let waited = 0; waited < ms; waited += 25) {
    const logs = await Promise.all(tabs.map((x) => x.log()));
    if (logs.every((l) => hideOf(l, t0).hiddenAt !== null)) break;
    await sleep(25);
  }
  await sleep(400);
  return Promise.all(tabs.map(async (x) => hideOf(await x.log(), t0)));
}

async function main(): Promise<void> {
  if (EXE === undefined) {
    console.log("UI_NOT_TESTED: Edge not found");
    process.exit(2);
  }
  const viewer = await startViewer();
  let viewerOpen = true;
  const origin = viewer.origin;
  const call = (method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> =>
    new Promise((ok, fail) => {
      const req = request({ host: "127.0.0.1", port: viewer.port, method, path, setHost: false, headers: { Host: `127.0.0.1:${viewer.port}`, ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", fail);
      if (body !== undefined) req.write(body);
      req.end();
    });
  const token = /<meta name="d2-csrf" content="([0-9a-f]{64})">/.exec((await call("GET", "/demo")).text)?.[1] ?? "";
  /** A change made by another client of the server (not a browser tab), so no tab announces it. */
  const external = (action: string) => call("POST", "/api/demo", JSON.stringify({ action }),
    { Origin: origin, "Content-Type": "application/json", "X-ReCollection-CSRF": token });

  const profile = mkdtempSync(join(tmpdir(), "g1-rights-profile-"));
  const browser = spawn(EXE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability", "--no-pings",
    "--disable-client-side-phishing-detection", "--metrics-recording-only", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"], { stdio: "ignore", windowsHide: true });
  const tabs: Tab[] = [];
  let product = "";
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
    product = String(((await (await fetch(`http://127.0.0.1:${devtools}/json/version`)).json()) as J).Browser);
    const open = async (name: string) => {
      const x = await Tab.open(devtools, name);
      tabs.push(x);
      return x;
    };
    const A = await open("A");
    const B = await open("B");
    const D = await open("D");
    await A.nav(`${origin}/demo`);
    await B.nav(`${origin}/demo`);
    await D.nav(`${origin}/`);
    for (const x of [A, B]) await x.waitFor(`document.body.getAttribute("data-settled")`);
    await D.waitFor(`document.body.getAttribute("data-settled")`);
    const reviewInA = async () => {
      await A.act(`[data-focus-key="act-RESET"]`);
      await A.waitFor(`document.querySelector('[data-focus-key="review"]') !== null`);
      return A.act(`[data-focus-key="review"]`, "CURRENT");
    };
    const contentInB = async () => {
      await B.act(`[data-focus-key="act-STATE"]`);
      return B.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`, 3000);
    };
    const contentInD = async () => {
      await D.nav(`${origin}/`);
      return D.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`, 3000);
    };

    // ---------- B08 (F4, F5): neutral labels and the DEMO_ONLY notice on the change screen ----------
    await B.front();
    await B.ev(`document.getElementById("nav-change").click()`);
    const shell = await B.ev(`(() => ({
      labels: ["SET_LEDGER_IN_SERVICE", "SET_LEDGER_NOT_RECORDED"].map((a) => document.querySelector('[data-action="' + a + '"]').textContent),
      text: document.getElementById("screen-change").innerText }))()`);
    await B.shot("G1_B08_demo_change_screen_labels.png", "/demo 4. 자료 변경: 중립 버튼 이름과 DEMO_ONLY 안내");
    const p08: string[] = [];
    for (const l of shell.labels as string[]) for (const s of ["IN_SERVICE", "NOT_RECORDED", "serviceStatus"]) if (l.includes(s)) p08.push(`label "${l}" contains ${s}`);
    if (!String(shell.text).includes("DEMO_ONLY") || !String(shell.text).includes("실제 권리 결정이 아닙니다")) p08.push("no DEMO_ONLY notice");
    record("G1-B08", { labels: shell.labels }, p08);

    // ---------- B01 / B02 (F2, F1): revoke in tab A; time until tab B (/demo) and tab D (/) show no revoked content ----------
    const cycles: J[] = [];
    for (let i = 0; i < CYCLES; i++) {
      const reviewed = await reviewInA();
      const okB = await contentInB();
      const okD = await contentInD();
      await B.observe();
      await D.observe();
      await A.ev(`(() => { window.__g1settled = null; new MutationObserver(() => { if (window.__g1settled === null && document.body.getAttribute("data-settled") === "BLOCKED")
        window.__g1settled = performance.timeOrigin + performance.now(); }).observe(document.body, { attributes: true, attributeFilter: ["data-settled"] }); return 1; })()`);
      await A.ev(`document.body.removeAttribute("data-settled")`);
      const t0 = await A.clickAt(`[data-focus-key="act-REVOKE_RIGHTS"]`);
      const tA = await A.waitFor(`window.__g1settled`, 3000);
      const [hb, hd] = await watchHide([B, D], t0);
      cycles.push({ cycle: i + 1, setup: { reviewed, tabB: okB === true, tabD: okD === true }, revokeAnsweredInAms: tA === null ? null : tA - t0,
        tabB: { hideMs: hb.hiddenAt === null ? null : hb.hiddenAt - t0, afterAnswerMs: hb.hiddenAt === null || tA === null ? null : hb.hiddenAt - tA, reshown: hb.reshown },
        tabD: { hideMs: hd.hiddenAt === null ? null : hd.hiddenAt - t0, afterAnswerMs: hd.hiddenAt === null || tA === null ? null : hd.hiddenAt - tA, reshown: hd.reshown } });
    }
    const latB = cycles.map((c) => c.tabB.hideMs).filter((x) => x !== null) as number[];
    const latD = cycles.map((c) => c.tabD.hideMs).filter((x) => x !== null) as number[];
    const p01: string[] = [];
    const p02: string[] = [];
    for (const c of cycles) {
      if (!c.setup.tabB || !c.setup.tabD) p01.push(`cycle ${c.cycle} setup`);
      if (c.tabB.hideMs === null) p01.push(`cycle ${c.cycle} tab B not hidden within ${WATCH_MS} ms`);
      else if (c.tabB.hideMs > HIDE_LIMIT_MS) p01.push(`cycle ${c.cycle} tab B hidden after ${c.tabB.hideMs} ms`);
      if (c.tabB.reshown) p01.push(`cycle ${c.cycle} tab B showed revoked content again`);
      if (c.tabD.hideMs === null) p02.push(`cycle ${c.cycle} tab D not hidden within ${WATCH_MS} ms`);
      else if (c.tabD.hideMs > HIDE_LIMIT_MS) p02.push(`cycle ${c.cycle} tab D hidden after ${c.tabD.hideMs} ms`);
      if (c.tabD.reshown) p02.push(`cycle ${c.cycle} tab D showed revoked content again`);
    }
    const dState = await D.ev(`[document.body.getAttribute("data-settled"), document.getElementById("status").textContent]`);
    const bState = await B.ev(`[document.body.getAttribute("data-settled"), document.getElementById("status").getAttribute("data-state")]`);
    record("G1-B01", { cycles: cycles.map((c) => ({ cycle: c.cycle, revokeAnsweredInAms: c.revokeAnsweredInAms, ...c.tabB })), latencyMs: stats(latB), finalTabB: bState }, p01);
    record("G1-B02", { cycles: cycles.map((c) => ({ cycle: c.cycle, ...c.tabD })), latencyMs: stats(latD), finalTabD: dState }, p02);
    await B.front();
    await B.ev(`document.getElementById("nav-visitor").click()`);
    await sleep(300);
    await B.shot("G1_B01_tabB_demo_after_revoke_in_tabA.png", "탭 B(/demo): 탭 A에서 권리 회수 직후");
    await D.front();
    await sleep(300);
    await D.shot("G1_B02_tabD_root_open_before_revoke.png", "탭 D(/, 회수 전에 열어 둔 D2-V0 화면): 탭 A에서 권리 회수 직후");

    // ---------- B03 (F1): a fresh navigation to / while rights are held ----------
    const E = await open("E");
    await E.nav(`${origin}/`);
    // Give a served viewer the time to render its scenario (the withheld page has no script and never settles).
    await E.waitFor(`document.body.getAttribute("data-settled")`, 1500);
    const fresh = await E.ev(`(() => ({ status: performance.getEntriesByType("navigation")[0]?.responseStatus ?? null,
      scripts: document.querySelectorAll("script").length, blocks: document.querySelectorAll("[data-b5-block]").length,
      ledger: ${JSON.stringify(LEDGER)}.filter((s) => document.body.textContent.includes(s)), held: document.querySelector('[data-state="RIGHTS_WITHHELD"]') !== null,
      demoLink: document.querySelector('a[href="/demo"]') !== null, text: document.body.innerText.slice(0, 400) }))()`);
    await E.shot("G1_B03_fresh_root_while_held.png", "새로 연 /: 권리 보류 중 서버가 보낸 보류 화면");
    const p03: string[] = [];
    if (fresh.status !== 409) p03.push(`status ${fresh.status}`);
    if (fresh.scripts !== 0 || fresh.blocks !== 0 || fresh.ledger.length !== 0) p03.push(`content ${JSON.stringify({ scripts: fresh.scripts, blocks: fresh.blocks, ledger: fresh.ledger })}`);
    if (!fresh.held || !fresh.demoLink) p03.push("no withheld notice or /demo link");
    record("G1-B03", fresh, p03);

    // ---------- B04 (F1): restore keeps everything withheld until a fresh demo review; the review brings it back ----------
    await B.observe();
    await D.observe();
    await A.act(`[data-focus-key="act-RESTORE_RIGHTS"]`);
    await sleep(700);
    const afterRestore = { tabBBlocks: await B.blocks(), tabDBlocks: await D.blocks(), tabDSettled: await D.ev(`document.body.getAttribute("data-settled")`),
      freshRootStatus: (await call("GET", "/")).status };
    await A.waitFor(`document.querySelector('[data-focus-key="review"]') !== null`, 3000);
    await A.ev(`document.body.removeAttribute("data-settled")`);
    const tReview = await A.clickAt(`[data-focus-key="review"]`);
    const back = { tabB: await B.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13 ? performance.timeOrigin + performance.now() : null`, WATCH_MS),
      tabD: await D.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11 ? performance.timeOrigin + performance.now() : null`, WATCH_MS) };
    const afterReview = { tabBReturnMs: back.tabB === null ? null : Math.round(back.tabB - tReview), tabDReturnMs: back.tabD === null ? null : Math.round(back.tabD - tReview),
      freshRootStatus: (await call("GET", "/")).status };
    const p04: string[] = [];
    if (afterRestore.tabBBlocks !== 0 || afterRestore.tabDBlocks !== 0 || afterRestore.freshRootStatus !== 409) p04.push(`after restore ${JSON.stringify(afterRestore)}`);
    if (afterReview.tabBReturnMs === null || afterReview.tabDReturnMs === null || afterReview.freshRootStatus !== 200) p04.push(`after review ${JSON.stringify(afterReview)}`);
    record("G1-B04", { afterRestore, afterReview }, p04);
    await D.front();
    await sleep(200);
    await D.shot("G1_B04_tabD_root_after_fresh_review.png", "탭 D(/): 복원 뒤 새 데모 검토가 끝난 다음");

    // ---------- B07 (F2, R08): an answer computed before the revocation, delivered after it, is never painted ----------
    await reviewInA();
    const okB7 = await contentInB();
    const hold = await B.holdFirstDemoResponse();
    await B.observe();
    await B.ev(`document.body.removeAttribute("data-settled")`);
    await B.clickAt(`[data-focus-key="act-STATE"]`);
    const gotHeld = await (async () => {
      for (let i = 0; i < 120 && hold.held() === null; i++) await sleep(25);
      return hold.held() !== null;
    })();
    const t7 = await A.clickAt(`[data-focus-key="act-REVOKE_RIGHTS"]`);
    await A.waitFor(`document.body.getAttribute("data-settled") === "BLOCKED"`, 3000);
    await sleep(300);
    await hold.release();
    await sleep(900);
    await hold.off();
    const log7 = await B.log();
    const r07 = { setup: okB7 === true, heldAnswer: gotHeld, shownAfterRevoke: log7.filter(([t, s]) => t >= t7 && s === 1).length,
      final: await B.ev(`[document.getElementById("status").getAttribute("data-state"), document.querySelectorAll("[data-q-block],[data-b5-block]").length]`) };
    await B.front();
    await B.ev(`document.getElementById("nav-visitor").click()`);
    await sleep(200);
    await B.shot("G1_B07_tabB_after_late_answer_released.png", "탭 B: 회수 전에 계산된 응답을 회수 뒤에 풀어 준 다음");
    record("G1-B07", r07, r07.setup && r07.heldAnswer && r07.shownAfterRevoke === 0 && r07.final[1] === 0 && r07.final[0] === "BLOCKED" ? [] : [`late answer ${JSON.stringify(r07)}`]);

    // ---------- B05 (F2): foreground revalidation after a change by another client (no tab announces it) ----------
    await reviewInA();
    const okB5 = await contentInB();
    const okD5 = await contentInD();
    await A.front();
    await sleep(300);
    await external("REVOKE_RIGHTS");
    await sleep(500);
    const whileHidden = { tabB: await B.blocks(), tabD: await D.blocks() };
    // Tab D first: tab B's own answer would be announced and would clear tab D before tab D is brought to the front.
    await D.observe();
    const tD5 = await D.now();
    await D.front();
    const [h5d] = await watchHide([D], tD5);
    await B.observe();
    const tB5 = await B.now();
    await B.front();
    const [h5b] = await watchHide([B], tB5);
    const r05 = { setup: okB5 === true && okD5 === true, whileHidden,
      tabB: { hideMs: h5b.hiddenAt === null ? null : h5b.hiddenAt - tB5, reshown: h5b.reshown }, tabD: { hideMs: h5d.hiddenAt === null ? null : h5d.hiddenAt - tD5, reshown: h5d.reshown } };
    const p05: string[] = [];
    if (!r05.setup) p05.push("setup");
    for (const [k, h] of [["tabB", r05.tabB], ["tabD", r05.tabD]] as const) {
      if (h.hideMs === null || h.hideMs > HIDE_LIMIT_MS || h.reshown) p05.push(`${k} ${JSON.stringify(h)}`);
    }
    record("G1-B05", r05, p05);

    // ---------- B06 (F2): a frozen tab that resumes asks again before showing anything ----------
    await reviewInA();
    const okB6 = await contentInB();
    await A.front();
    await sleep(300);
    const preFreeze = { blocks: await B.blocks(), state: await B.ev(`document.getElementById("status").getAttribute("data-state")`) };
    await B.observe();
    // Nothing can change in a frozen tab, so any hide recorded after the observer started happened after the resume.
    const tObs6 = (await B.log())[0]?.[0] ?? 0;
    await B.send("Page.setWebLifecycleState", { state: "frozen" });
    await external("REVOKE_RIGHTS");
    await sleep(300);
    // Reference on the page clock of the active tab A (tab B cannot be evaluated while frozen).
    const tR = await A.now();
    await B.send("Page.setWebLifecycleState", { state: "active" });
    const [h6] = await watchHide([B], tObs6);
    const log6 = (await B.log()).map(([t, s, b]) => [Math.round((t - tR) * 10) / 10, s, b]);
    const r06 = { setup: okB6 === true && preFreeze.blocks === 13, preFreeze, hideAfterResumeMs: h6.hiddenAt === null ? null : Math.round((h6.hiddenAt - tR) * 10) / 10,
      reshown: h6.reshown, observerLogRelativeToResumeMs: log6,
      note: "measured against tab A's clock; a value of a few ms or slightly below 0 is the clock offset between the two tabs" };
    record("G1-B06", r06, r06.setup && r06.hideAfterResumeMs !== null && r06.hideAfterResumeMs > -50 && r06.hideAfterResumeMs <= HIDE_LIMIT_MS && !r06.reshown
      ? [] : [`resume ${JSON.stringify(r06)}`]);

    // ---------- B09 (INFO): residual case: another client revokes while this tab stays in front with no lifecycle event ----------
    await reviewInA();
    const okB9 = await contentInB();
    await B.front();
    await sleep(300);
    await B.observe();
    const t9 = await B.now();
    await external("REVOKE_RIGHTS");
    const [h9] = await watchHide([B], t9, 2000);
    record("G1-B09", { setup: okB9 === true, observedMs: 2000, hiddenWithinMs: h9.hiddenAt === null ? null : h9.hiddenAt - t9,
      note: "No tab announces a change made outside the browser; the tab hides it on its next request, focus, visibility or resume event." }, [], true);

    // ---------- B10 (F2): fail closed when the server is gone ----------
    await reviewInA();
    const okB10 = await contentInB();
    const okD10 = await contentInD();
    await A.front();
    await sleep(300);
    await B.observe();
    await D.observe();
    await viewer.close();
    viewerOpen = false;
    await sleep(200);
    const tB10 = await B.now();
    await B.front();
    const [h10b] = await watchHide([B], tB10);
    const tD10 = await D.now();
    await D.front();
    const [h10d] = await watchHide([D], tD10);
    const r10 = { setup: okB10 === true && okD10 === true, tabB: { hideMs: h10b.hiddenAt === null ? null : h10b.hiddenAt - tB10, state: await B.ev(`document.getElementById("status").getAttribute("data-state")`) },
      tabD: { hideMs: h10d.hiddenAt === null ? null : h10d.hiddenAt - tD10, state: await D.ev(`document.getElementById("status").getAttribute("data-state")`) } };
    await B.front();
    await B.ev(`document.getElementById("nav-visitor").click()`);
    await sleep(200);
    await B.shot("G1_B10_tabB_server_stopped.png", "탭 B: 서버가 멈춘 뒤 탭으로 돌아왔을 때");
    record("G1-B10", r10, r10.setup && r10.tabB.hideMs !== null && r10.tabB.hideMs <= HIDE_LIMIT_MS && r10.tabD.hideMs !== null && r10.tabD.hideMs <= HIDE_LIMIT_MS
      ? [] : [`server stopped ${JSON.stringify(r10)}`]);

    // ---------- U (all tabs): no script exception, no console error, same-origin requests only ----------
    const pU: string[] = [];
    const tabReport = tabs.map((x) => ({ tab: x.name, exceptions: x.exceptions, consoleErrors: x.consoleErrors, networkErrors: [...new Set(x.networkErrors)],
      requests: [...new Set(x.requests.map((u) => u.replace(origin, "<origin>")))] }));
    for (const x of tabReport) {
      if (x.exceptions.length) pU.push(`${x.tab} exceptions ${x.exceptions.join(" | ")}`);
      if (x.consoleErrors.length) pU.push(`${x.tab} console ${x.consoleErrors.join(" | ")}`);
      const foreign = x.requests.filter((u) => !u.startsWith("<origin>") && u !== "about:blank");
      if (foreign.length) pU.push(`${x.tab} foreign ${foreign.join(",")}`);
    }
    record("G1-U01", { tabs: tabReport }, pU);
  } finally {
    for (const x of tabs) x.close();
    await sleep(400);
    if (browser.exitCode === null) browser.kill();
    if (viewerOpen) await viewer.close();
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
  const counted = Object.values(results).filter((r) => !r.info);
  const evidence = { evidenceVersion: "g1-rights-qa-1", tool: "tools/local-viewer/rights-qa.ts (CDP over Node 24 built-ins; no npm package)", browser: product,
    hideLimitMs: HIDE_LIMIT_MS, watchMs: WATCH_MS, cycles: CYCLES, passed: counted.filter((r) => r.pass).length, checks: counted.length, results, screenshots: shots };
  writeFileSync(join(OUT as string, "G1_RIGHTS_QA.json"), JSON.stringify(evidence, null, 2) + "\n", "utf8");
  console.log(`browser ${product}; checks ${counted.length}, passed ${counted.filter((r) => r.pass).length}; INFO ${Object.values(results).length - counted.length}; screenshots ${shots.length}`);
  process.exitCode = counted.every((r) => r.pass) ? 0 : 1;
}

await main();
