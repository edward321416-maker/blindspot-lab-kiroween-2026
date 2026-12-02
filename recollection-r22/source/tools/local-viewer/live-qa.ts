// DEV1 B09 (ADR-0011): focused browser check of server-to-browser invalidation in real headless Edge (CDP over Node 24
// built-ins; no npm package). An independent HTTP client (this script, not a browser tab) changes the demo state while
// /demo and / stay open, visible and focused in two separate windows, with no focus, visibility or resume event during the
// measurement. It measures how long revoked ARC-02 content stays on screen and checks restoration and review, a pending
// request, forged stream messages, stream gaps and reconnection, a hidden tab, cross-origin access to the stream, the
// absence of polling, and a stopped server. It writes only into --out (outside the repository) and never into reports/.
// Exit code 0 means all 12 checks passed.
// Run: node tools/local-viewer/live-qa.ts --out <dir> [--cycles 10]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startViewer } from "./server.ts";

type J = Record<string, any>;
const arg = (name: string): string | undefined => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const OUT = arg("--out");
if (OUT === undefined) {
  console.log("usage: node tools/local-viewer/live-qa.ts --out <dir> [--cycles N]");
  process.exit(2);
}
const CYCLES = Number(arg("--cycles") ?? "10");
mkdirSync(OUT, { recursive: true });
const EXE = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => existsSync(p));
const LEDGER = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service."];
const KIND = "recollection-demo-state";
const HIDE_LIMIT_MS = 1000;
const WATCH_MS = 3000;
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
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? null : { n: s.length, min: round(s[0]), median: round(s[Math.floor((s.length - 1) / 2)]), p90: round(s[Math.ceil(s.length * 0.9) - 1]), max: round(s[s.length - 1]) };
};
const json = (t: string): J | null => {
  try {
    return JSON.parse(t) as J;
  } catch {
    return null;
  }
};

/** Same observer as the G1 check: logs every change between "revoked content shown" and "not shown" (page clock). */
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
/** Counts lifecycle events from now on, and records each fetch call: page clock and whether revoked content was on screen. */
const LIFECYCLE = `(() => {
  window.__b09ev = { visibilitychange: 0, focus: 0, blur: 0, pageshow: 0, pagehide: 0, freeze: 0, resume: 0 };
  window.__b09fetch = [];
  if (!window.__b09on) {
    window.__b09on = true;
    for (const k of ["visibilitychange", "freeze", "resume"]) document.addEventListener(k, () => { window.__b09ev[k] += 1; }, true);
    for (const k of ["focus", "blur", "pageshow", "pagehide"]) window.addEventListener(k, (e) => { if (e.target === window || e.target === document) window.__b09ev[k] += 1; }, true);
    const f = window.fetch;
    const L = ${JSON.stringify(LEDGER)};
    const shown = () => document.querySelectorAll("[data-q-block],[data-b5-block]").length > 0 || L.some((s) => document.body.textContent.includes(s));
    window.fetch = function (...a) { window.__b09fetch.push([performance.timeOrigin + performance.now(), String(a[0]), shown()]); return f.apply(this, a); };
  }
  return { visible: document.visibilityState, hasFocus: document.hasFocus() };
})()`;
const LIFE = `({ ...window.__b09ev, visible: document.visibilityState, hasFocus: document.hasFocus() })`;
const STATUS_WATCH = `(() => { window.__b09states = []; const s = document.getElementById("status");
  new MutationObserver(() => window.__b09states.push(s.getAttribute("data-state"))).observe(s, { attributes: true, attributeFilter: ["data-state"] }); return 1; })()`;

class Tab {
  private id = 0;
  private wait = new Map<number, (m: J) => void>();
  private loaded: () => void = () => undefined;
  paused: (e: J) => void = () => undefined;
  readonly exceptions: string[] = [];
  readonly consoleErrors: string[] = [];
  readonly networkErrors: string[] = [];
  readonly requests: { at: number; url: string; method: string }[] = [];
  readonly responses: { at: number; url: string; status: number }[] = [];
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
      } else if (m.method === "Network.requestWillBeSent") this.requests.push({ at: nowMs(), url: String(m.params.request?.url), method: String(m.params.request?.method) });
      else if (m.method === "Network.responseReceived") this.responses.push({ at: nowMs(), url: String(m.params.response?.url), status: Number(m.params.response?.status) });
      else if (m.method === "Fetch.requestPaused") this.paused(m.params);
    });
  }
  static async attach(devtools: number, targetId: string, name: string): Promise<Tab> {
    const ws = new WebSocket(`ws://127.0.0.1:${devtools}/devtools/page/${targetId}`);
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
  clickAt(sel: string): Promise<number> {
    return this.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error(${JSON.stringify(`missing ${sel}`)});
      const t = performance.timeOrigin + performance.now(); e.click(); return t; })()`);
  }
  blocks(): Promise<number> {
    return this.ev(`document.querySelectorAll("[data-q-block],[data-b5-block]").length`);
  }
  state(): Promise<string | null> {
    return this.ev(`document.getElementById("status")?.getAttribute("data-state") ?? null`);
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
  /** Offset of the page clock against this script's clock (best of 5 round trips) and that round trip. */
  async clock(): Promise<{ off: number; rtt: number }> {
    let best = { off: 0, rtt: Number.POSITIVE_INFINITY };
    for (let i = 0; i < 5; i++) {
      const a = nowMs();
      const p = await this.now();
      const b = nowMs();
      if (b - a < best.rtt) best = { off: p - (a + b) / 2, rtt: b - a };
    }
    return best;
  }
  since(t: number, path: string): number {
    return this.requests.filter((r) => r.at >= t && r.url.includes(path)).length;
  }
  async shot(file: string, caption: string): Promise<void> {
    const r = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const buf = Buffer.from(r.data as string, "base64");
    writeFileSync(join(OUT as string, file), buf);
    shots.push({ file, sha256: sha(buf), caption });
  }
  close(): void {
    this.ws.close();
  }
}

function hideOf(log: [number, number, number][], t0: number): { hiddenAt: number | null; reshown: boolean } {
  const i = log.findIndex(([t, shown]) => shown === 0 && t >= t0 - 0.5);
  if (i < 0) return { hiddenAt: null, reshown: false };
  return { hiddenAt: log[i][0], reshown: log.slice(i + 1).some(([, shown]) => shown === 1) };
}
async function watchHide(tabs: Tab[], t0s: number[], ms = WATCH_MS): Promise<{ hiddenAt: number | null; reshown: boolean }[]> {
  for (let waited = 0; waited < ms; waited += 25) {
    const logs = await Promise.all(tabs.map((x) => x.log()));
    if (logs.every((l, i) => hideOf(l, t0s[i]).hiddenAt !== null)) break;
    await sleep(25);
  }
  await sleep(400);
  return Promise.all(tabs.map(async (x, i) => hideOf(await x.log(), t0s[i])));
}
const shownAfter = (log: [number, number, number][], t: number) => log.filter(([at, s]) => at >= t && s === 1).length;
const quiet = (life: J) => ["visibilitychange", "focus", "blur", "pageshow", "pagehide", "freeze", "resume"].every((k) => life[k] === 0);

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
  /** A change by another client of the server (not a browser tab and without a tab id). */
  const external = async (action: string, extra: J = {}) => {
    const r = await call("POST", "/api/demo", JSON.stringify({ action, ...extra }), api);
    return { status: r.status, json: json(r.text) };
  };
  const review = async () => {
    const s = await external("STATE");
    return external("DEMO_MARK_REVIEWED", { draftsDigest: s.json?.draftsDigest });
  };
  /** One look at GET /api/events: status and the first message, then the connection is dropped. */
  const probe = (headers: Record<string, string> = {}, path = "/api/events", method = "GET"): Promise<{ status: number; first: string }> => new Promise((ok) => {
    const req = request({ host: "127.0.0.1", port: viewer.port, method, path, setHost: false, agent: false,
      headers: { Host: `127.0.0.1:${viewer.port}`, Accept: "text/event-stream", ...headers } }, (res) => {
      let buf = "";
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        req.destroy();
        ok({ status: res.statusCode ?? 0, first: buf });
      };
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        if (/data: [^\n]*\n\n/.test(buf)) done();
      });
      res.on("end", done);
      setTimeout(done, 1500);
    });
    req.on("error", () => ok({ status: 0, first: "" }));
    req.end();
  });
  /** What the server itself answers right now, to every client. */
  const serverNow = async () => {
    const root = await call("GET", "/");
    const pv = await call("POST", "/api/preview", JSON.stringify({ scenarioId: "BASELINE_QUOTE" }), api);
    const st = await external("STATE");
    const ev = await probe();
    return { getRoot: root.status, rootIsHeldPage: root.text.includes('data-state="RIGHTS_WITHHELD"'), postPreview: pv.status, previewError: json(pv.text)?.error ?? null,
      demoReview: st.json?.review?.status ?? null, demoB5: st.json?.b5?.kind ?? null, demoBlocks: st.json?.b5?.blocks?.length ?? null,
      demoQuestions: st.json?.questions?.length ?? null, stateVersion: st.json?.stateVersion ?? null, getEvents: ev.status, eventsFirstMessage: ev.first.trim() || null };
  };

  const profile = mkdtempSync(join(tmpdir(), "b09-live-profile-"));
  const browser = spawn(EXE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability", "--no-pings",
    "--disable-client-side-phishing-detection", "--metrics-recording-only", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"], { stdio: "ignore", windowsHide: true });
  const tabs: Tab[] = [];
  let product = "";
  let foreign: Server | null = null;
  let bws: WebSocket | null = null;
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
    const targetOf = new Map<Tab, string>();
    const make = async (name: string, newWindow: boolean) => {
      const { targetId } = await bsend("Target.createTarget", { url: "about:blank", newWindow });
      const x = await Tab.attach(devtools, String(targetId), name);
      tabs.push(x);
      targetOf.set(x, String(targetId));
      return x;
    };
    const windowOf = async (x: Tab) => (await bsend("Browser.getWindowForTarget", { targetId: targetOf.get(x) })).windowId as number;
    const P = await make("P", true);
    const H = await make("H", false);
    const R = await make("R", true);
    const windows = { P: await windowOf(P), H: await windowOf(H), R: await windowOf(R) };
    for (const x of [P, R]) await x.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await P.nav(`${origin}/demo`);
    await H.nav(`${origin}/demo`);
    await R.nav(`${origin}/`);
    await P.front();

    /** Reviewed demo state set by the independent client, then fresh /demo and / pages showing its content. */
    const prepare = async (): Promise<boolean> => {
      await external("RESET");
      await review();
      await P.nav(`${origin}/demo`);
      await R.nav(`${origin}/`);
      const okP = await P.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`, 4000);
      const okR = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`, 4000);
      await P.ev(`document.getElementById("nav-visitor").click()`);
      await P.front();
      for (const x of [P, R]) await x.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await sleep(200);
      return okP === true && okR === true;
    };
    const t0Of = async (xs: Tab[]) => {
      const clocks = [];
      for (const x of xs) clocks.push(await x.clock());
      return clocks;
    };

    // ---------- B09-01 / B09-02: independent client revokes; /demo and / are visible and focused, no lifecycle event ----------
    const cycles: J[] = [];
    let serverAfterRevoke: J | null = null;
    for (let i = 0; i < CYCLES; i++) {
      const ready = await prepare();
      const [cP, cR] = await t0Of([P, R]);
      const before = { P: await P.ev(LIFECYCLE), R: await R.ev(LIFECYCLE) };
      await P.observe();
      await R.observe();
      const t0 = nowMs();
      const rv = await external("REVOKE_RIGHTS");
      const t1 = nowMs();
      const [hp, hr] = await watchHide([P, R], [t0 + cP.off, t0 + cR.off]);
      const life = { P: await P.ev(LIFE), R: await R.ev(LIFE) };
      if (i === 0) serverAfterRevoke = await serverNow();
      cycles.push({ cycle: i + 1, ready, before, revokeStatus: rv.status, revokeVersion: rv.json?.stateVersion ?? null, answeredMs: round(t1 - t0),
        P: { hideMs: hp.hiddenAt === null ? null : round(hp.hiddenAt - cP.off - t0), reshown: hp.reshown, clockRttMs: round(cP.rtt), life: life.P, state: await P.state() },
        R: { hideMs: hr.hiddenAt === null ? null : round(hr.hiddenAt - cR.off - t0), reshown: hr.reshown, clockRttMs: round(cR.rtt), life: life.R, state: await R.state() } });
    }
    const latP = cycles.map((c) => c.P.hideMs).filter((x) => x !== null) as number[];
    const latR = cycles.map((c) => c.R.hideMs).filter((x) => x !== null) as number[];
    for (const [id, k] of [["B09-01", "P"], ["B09-02", "R"]] as const) {
      const p: string[] = [];
      for (const c of cycles) {
        const m = c[k];
        if (!c.ready) p.push(`cycle ${c.cycle} setup`);
        if (c.before[k].visible !== "visible" || c.before[k].hasFocus !== true || m.life.visible !== "visible" || m.life.hasFocus !== true) p.push(`cycle ${c.cycle} not visible and focused`);
        if (!quiet(m.life)) p.push(`cycle ${c.cycle} lifecycle event ${JSON.stringify(m.life)}`);
        if (m.hideMs === null) p.push(`cycle ${c.cycle} still shown after ${WATCH_MS} ms (state ${m.state})`);
        else if (m.hideMs > HIDE_LIMIT_MS) p.push(`cycle ${c.cycle} hidden after ${m.hideMs} ms`);
        if (m.reshown) p.push(`cycle ${c.cycle} shown again`);
      }
      record(id, { page: k === "P" ? "/demo" : "/", latencyMs: stats(k === "P" ? latP : latR), cycles: cycles.map((c) => ({ cycle: c.cycle, answeredMs: c.answeredMs, ...c[k] })),
        windows, serverAfterRevoke }, p);
    }
    await P.shot("B09_01_demo_after_external_revoke.png", "/demo 창(보이고 초점 있음): 독립 클라이언트가 권리를 회수한 뒤");
    await R.shot("B09_02_root_after_external_revoke.png", "/ 창(보이고 초점 있음): 독립 클라이언트가 권리를 회수한 뒤");

    // ---------- B09-03: restoration alone; both pages ask the server again and stay withheld ----------
    {
      await P.observe();
      await R.observe();
      const [cP, cR] = await t0Of([P, R]);
      const t = nowMs();
      await external("RESTORE_RIGHTS");
      await sleep(1500);
      const m = { askedDemo: P.since(t, "/api/demo"), askedPreview: R.since(t, "/api/preview"), P: { blocks: await P.blocks(), state: await P.state(), shown: shownAfter(await P.log(), t + cP.off) },
        R: { blocks: await R.blocks(), state: await R.state(), shown: shownAfter(await R.log(), t + cR.off) }, server: await serverNow() };
      await P.shot("B09_03_demo_after_external_restore_only.png", "/demo: 독립 클라이언트가 권리만 복원한 뒤 (새 검토 전)");
      const p: string[] = [];
      if (m.askedDemo < 1 || m.askedPreview < 1) p.push(`did not ask the server ${m.askedDemo}/${m.askedPreview}`);
      if (m.P.blocks !== 0 || m.R.blocks !== 0 || m.P.shown !== 0 || m.R.shown !== 0) p.push(`content shown ${JSON.stringify(m)}`);
      if (m.P.state === "CURRENT" || m.R.state !== "RIGHTS_WITHHELD") p.push(`states ${m.P.state}/${m.R.state}`);
      record("B09-03", m, p);
    }

    // ---------- B09-04: fresh review by the independent client; content returns only through new validated answers ----------
    {
      const [cP, cR] = await t0Of([P, R]);
      const t = nowMs();
      await review();
      const okP = await P.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`, 3000);
      const okR = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`, 3000);
      const backAt = (log: [number, number, number][], off: number) => {
        const e = log.find(([at, s]) => at >= t + off && s === 1);
        return e === undefined ? null : round(e[0] - off - t);
      };
      const m = { P: { back: okP === true, returnMs: backAt(await P.log(), cP.off), answers200: P.responses.filter((r) => r.at >= t && r.url.endsWith("/api/demo") && r.status === 200).length, state: await P.state() },
        R: { back: okR === true, returnMs: backAt(await R.log(), cR.off), answers200: R.responses.filter((r) => r.at >= t && r.url.endsWith("/api/preview") && r.status === 200).length, state: await R.state() } };
      await P.shot("B09_04_demo_after_external_review.png", "/demo: 독립 클라이언트가 새로 데모 검토한 뒤 (서버 응답으로 다시 표시)");
      await R.shot("B09_04_root_after_external_review.png", "/: 독립 클라이언트가 새로 데모 검토한 뒤");
      const p: string[] = [];
      for (const k of ["P", "R"] as const) if (!m[k].back || m[k].answers200 < 1) p.push(`${k} ${JSON.stringify(m[k])}`);
      record("B09-04", m, p);
    }

    // ---------- B09-05: a visitor choice is pending (answer held); the independent client revokes; the late answer is never painted ----------
    {
      await P.ev(`document.getElementById("nav-visitor").click()`);
      let held: J | null = null;
      P.paused = (e) => {
        if (held === null) held = e;
        else void P.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => undefined);
      };
      await P.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/demo", requestStage: "Response" }] });
      await P.ev(`document.getElementById("Q1-evidence-0").click()`);
      await P.ev(`document.getElementById("Q1-choice-0").click()`);
      await P.observe();
      await P.clickAt(`[data-focus-key="submit-Q1"]`);
      for (let i = 0; i < 120 && held === null; i++) await sleep(25);
      const pendingBlocks = await P.blocks();
      const [cP] = await t0Of([P]);
      const t = nowMs();
      await external("REVOKE_RIGHTS");
      const [h] = await watchHide([P], [t + cP.off]);
      const whilePending = { hideMs: h.hiddenAt === null ? null : round(h.hiddenAt - cP.off - t), blocks: await P.blocks() };
      const tRelease = nowMs();
      if (held !== null) await P.send("Fetch.continueRequest", { requestId: (held as J).requestId }).catch(() => undefined);
      await sleep(1000);
      P.paused = () => undefined;
      await P.send("Fetch.disable");
      const m = { heldAnswer: held !== null, pendingBlocks, whilePending, shownAfterRelease: shownAfter(await P.log(), tRelease + cP.off), final: { state: await P.state(), blocks: await P.blocks() } };
      await P.shot("B09_05_demo_late_answer_after_external_revoke.png", "/demo: 대기 중이던 방문자 선택 응답을 회수 뒤에 풀어 준 다음");
      const p: string[] = [];
      if (!m.heldAnswer || m.pendingBlocks !== 13) p.push(`setup ${m.heldAnswer} ${m.pendingBlocks}`);
      if (whilePending.hideMs === null || whilePending.hideMs > HIDE_LIMIT_MS) p.push(`not hidden while the request was pending ${JSON.stringify(whilePending)}`);
      if (m.shownAfterRelease !== 0 || m.final.blocks !== 0 || m.final.state !== "BLOCKED") p.push(`late answer ${JSON.stringify(m)}`);
      record("B09-05", m, p);
    }

    // ---------- B09-06: forged and unreadable stream messages (substituted at the network layer) never show content ----------
    {
      const forged = [`retry: 1000\ndata: ${JSON.stringify({ kind: KIND, stateVersion: 999999 })}\n\n`, `data: ${JSON.stringify({ kind: KIND, stateVersion: 5, approved: true })}\n\n`];
      const used = { P: [] as number[], R: [] as number[] };
      for (const [k, x] of [["P", P], ["R", R]] as const) {
        const queue = [...forged];
        x.paused = (e) => {
          const body = queue.shift();
          if (body === undefined) {
            void x.send("Fetch.continueRequest", { requestId: e.requestId }).catch(() => undefined);
            return;
          }
          used[k].push(nowMs());
          void x.send("Fetch.fulfillRequest", { requestId: e.requestId, responseCode: 200, body: Buffer.from(body, "utf8").toString("base64"),
            responseHeaders: [{ name: "Content-Type", value: "text/event-stream; charset=utf-8" }, { name: "Cache-Control", value: "no-store" }] }).catch(() => undefined);
        };
        await x.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/events*", requestStage: "Response" }] });
      }
      await P.observe();
      await R.observe();
      const [cP, cR] = await t0Of([P, R]);
      const t = nowMs();
      viewer.server.closeAllConnections();
      for (let i = 0; i < 240 && (used.P.length < 2 || used.R.length < 2); i++) await sleep(25);
      await sleep(1000);
      for (const x of [P, R]) {
        x.paused = () => undefined;
        await x.send("Fetch.disable");
      }
      const askedAfterForgery = used.P.length > 0 ? P.since(used.P[0], "/api/demo") : 0;
      const m = { forgedDelivered: { P: used.P.length, R: used.R.length }, askedDemoAfterForgedVersion: askedAfterForgery,
        P: { shown: shownAfter(await P.log(), t + cP.off), blocks: await P.blocks(), state: await P.state() },
        R: { shown: shownAfter(await R.log(), t + cR.off), blocks: await R.blocks(), state: await R.state() }, server: await serverNow() };
      await P.shot("B09_06_demo_after_forged_stream_messages.png", "/demo: 위조·판독 불가 알림을 네트워크 계층에서 넣은 뒤");
      const p: string[] = [];
      if (m.forgedDelivered.P < 2 || m.forgedDelivered.R < 2) p.push(`forged messages not delivered ${JSON.stringify(m.forgedDelivered)}`);
      if (m.askedDemoAfterForgedVersion < 1) p.push("the forged version did not make /demo ask the server");
      for (const k of ["P", "R"] as const) {
        if (m[k].shown !== 0 || m[k].blocks !== 0) p.push(`${k} content shown ${JSON.stringify(m[k])}`);
        if (m[k].state !== "OFFLINE") p.push(`${k} final state ${m[k].state}`);
      }
      record("B09-06", m, p);
    }

    // ---------- B09-07: the stream drops, the independent client revokes during the gap; nothing comes back ----------
    {
      const ready = await prepare();
      await P.observe();
      await R.observe();
      const [cP, cR] = await t0Of([P, R]);
      const t = nowMs();
      viewer.server.closeAllConnections();
      await external("REVOKE_RIGHTS");
      const [hp, hr] = await watchHide([P, R], [t + cP.off, t + cR.off]);
      await sleep(2500);
      const m = { ready, P: { hideMs: hp.hiddenAt === null ? null : round(hp.hiddenAt - cP.off - t), reshown: (await watchHide([P], [t + cP.off], 0))[0].reshown, reconnected: P.since(t, "/api/events"), state: await P.state(), blocks: await P.blocks() },
        R: { hideMs: hr.hiddenAt === null ? null : round(hr.hiddenAt - cR.off - t), reshown: (await watchHide([R], [t + cR.off], 0))[0].reshown, reconnected: R.since(t, "/api/events"), state: await R.state(), blocks: await R.blocks() } };
      await R.shot("B09_07_root_after_gap_and_reconnect.png", "/: 알림 연결이 끊긴 사이 회수, 다시 연결된 뒤");
      const p: string[] = [];
      if (!ready) p.push("setup");
      for (const k of ["P", "R"] as const) {
        if (m[k].hideMs === null || m[k].hideMs > HIDE_LIMIT_MS || m[k].reshown) p.push(`${k} ${JSON.stringify(m[k])}`);
        if (m[k].reconnected < 1) p.push(`${k} did not reconnect`);
      }
      if (m.P.state !== "BLOCKED" || m.R.state !== "RIGHTS_WITHHELD") p.push(`final ${m.P.state}/${m.R.state}`);
      record("B09-07", m, p);
    }

    // ---------- B09-08: the stream drops with no change; cleared at the drop, back only through fresh answers ----------
    {
      const ready = await prepare();
      await P.observe();
      await R.observe();
      const [cP, cR] = await t0Of([P, R]);
      const t = nowMs();
      viewer.server.closeAllConnections();
      const [hp, hr] = await watchHide([P, R], [t + cP.off, t + cR.off], 1500);
      const okP = await P.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`, 4000);
      const okR = await R.waitFor(`document.querySelectorAll("[data-b5-block]").length === 11`, 4000);
      const m = { ready, P: { hideMs: hp.hiddenAt === null ? null : round(hp.hiddenAt - cP.off - t), back: okP === true, reconnected: P.since(t, "/api/events"),
        answers200: P.responses.filter((r) => r.at >= t && r.url.endsWith("/api/demo") && r.status === 200).length },
        R: { hideMs: hr.hiddenAt === null ? null : round(hr.hiddenAt - cR.off - t), back: okR === true, reconnected: R.since(t, "/api/events"),
          answers200: R.responses.filter((r) => r.at >= t && r.url.endsWith("/api/preview") && r.status === 200).length } };
      await P.shot("B09_08_demo_after_reconnect_without_change.png", "/demo: 알림 연결이 끊겼다가 변경 없이 다시 연결된 뒤");
      const p: string[] = [];
      if (!ready) p.push("setup");
      for (const k of ["P", "R"] as const) {
        if (m[k].hideMs === null || m[k].hideMs > HIDE_LIMIT_MS) p.push(`${k} not cleared at the drop ${JSON.stringify(m[k])}`);
        if (!m[k].back || m[k].reconnected < 1 || m[k].answers200 < 1) p.push(`${k} not back through a fresh answer ${JSON.stringify(m[k])}`);
      }
      record("B09-08", m, p);
    }

    // ---------- B09-09: a hidden tab is cleared when it is shown, before it asks anything ----------
    {
      const ready = await prepare();
      await H.nav(`${origin}/demo`);
      const okH = await H.waitFor(`document.querySelectorAll("[data-q-block],[data-b5-block]").length === 13`, 4000);
      await H.ev(`document.getElementById("nav-visitor").click()`);
      const hiddenBefore = await H.ev(`document.visibilityState`);
      await H.ev(LIFECYCLE);
      await H.observe();
      const t = nowMs();
      await external("REVOKE_RIGHTS");
      await sleep(800);
      const whileHidden = { blocks: await H.blocks(), requests: H.since(t, "/api/") };
      const tFront = await H.now();
      await H.front();
      const [h] = await watchHide([H], [tFront]);
      const fetches = ((await H.ev("window.__b09fetch")) as [number, string, boolean][]).filter(([at]) => at >= tFront);
      const m = { ready: ready && okH === true, hiddenBefore, whileHidden, hideAfterShownMs: h.hiddenAt === null ? null : round(h.hiddenAt - tFront), reshown: h.reshown,
        firstRequestAfterShownMs: fetches.length === 0 ? null : round(fetches[0][0] - tFront), contentOnScreenAtFirstRequest: fetches.length === 0 ? null : fetches[0][2],
        clearedBeforeFirstRequest: h.hiddenAt !== null && (fetches.length === 0 || fetches[0][2] === false),
        final: { state: await H.state(), blocks: await H.blocks() } };
      await H.ev(`document.getElementById("nav-visitor").click()`);
      await H.shot("B09_09_hidden_tab_after_shown.png", "숨은 탭: 숨어 있는 동안 회수, 앞으로 가져온 직후");
      await P.front();
      const p: string[] = [];
      if (!m.ready || m.hiddenBefore !== "hidden") p.push(`setup ${m.ready} ${m.hiddenBefore}`);
      if (m.hideAfterShownMs === null || m.hideAfterShownMs > HIDE_LIMIT_MS || m.reshown) p.push(`shown ${JSON.stringify(m)}`);
      if (!m.clearedBeforeFirstRequest) p.push(`asked before clearing ${JSON.stringify(m)}`);
      if (m.final.state !== "BLOCKED" || m.final.blocks !== 0) p.push(`final ${JSON.stringify(m.final)}`);
      record("B09-09", m, p);
    }

    // ---------- B09-10: a page of another origin cannot open or read the stream; header checks from another client ----------
    {
      const page = `<!doctype html><meta charset="utf-8"><title>foreign origin</title><p id="o">foreign origin page</p><script>
window.__fx = { open: 0, msg: 0, err: 0 };
const es = new EventSource("http://127.0.0.1:${viewer.port}/api/events");
es.onopen = () => { window.__fx.open += 1; };
es.onmessage = () => { window.__fx.msg += 1; };
es.onerror = () => { window.__fx.err += 1; es.close(); };
</script>`;
      const srv = createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(page);
      });
      foreign = srv;
      await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
      const fport = (srv.address() as { port: number }).port;
      const F = await make("F", true);
      await F.nav(`http://127.0.0.1:${fport}/`);
      await sleep(2000);
      const fx = await F.ev(`(() => { document.getElementById("o").textContent = "다른 출처 페이지 (127.0.0.1:${fport}) → /api/events: " + JSON.stringify(window.__fx); return window.__fx; })()`);
      const seen = F.responses.filter((r) => r.url.includes("/api/events")).map((r) => r.status);
      await F.shot("B09_10_foreign_origin_page.png", "다른 출처 페이지: 알림 연결을 열지 못함");
      await bsend("Target.closeTarget", { targetId: targetOf.get(F) });
      const headers = {
        wrongHost: (await probe({ Host: `localhost:${viewer.port}` })).status,
        foreignOrigin: (await probe({ Origin: `http://127.0.0.1:${fport}` })).status,
        crossSite: (await probe({ "Sec-Fetch-Site": "cross-site" })).status,
        noEventStreamAccept: (await probe({ Accept: "*/*" })).status,
        post: (await probe({}, "/api/events", "POST")).status,
        extraPath: (await probe({}, "/api/events/x")).status,
        badTab: (await probe({}, "/api/events?tab=XYZ")).status,
      };
      const ok = await probe();
      const first = /data: ([^\n]*)\n\n/.exec(ok.first)?.[1] ?? "";
      const m = { foreignPage: fx, viewerAnswersSeenByForeignPage: seen, headers, sameOrigin: { status: ok.status, firstMessageKeys: Object.keys(json(first) ?? {}).sort(), containsToken: ok.first.includes(token) } };
      const want = { wrongHost: 421, foreignOrigin: 403, crossSite: 403, noEventStreamAccept: 406, post: 405, extraPath: 404, badTab: 404 };
      const p: string[] = [];
      if (fx === null || fx.open !== 0 || fx.msg !== 0) p.push(`foreign page read the stream ${JSON.stringify(fx)}`);
      if (seen.length !== 0 && !seen.every((s) => s === 403)) p.push(`foreign page got ${seen.join(",")}`);
      for (const [k, w] of Object.entries(want)) if ((headers as J)[k] !== w) p.push(`${k} ${(headers as J)[k]}`);
      if (ok.status !== 200 || m.sameOrigin.firstMessageKeys.join(",") !== "kind,stateVersion" || m.sameOrigin.containsToken) p.push(`same-origin stream ${JSON.stringify(m.sameOrigin)}`);
      record("B09-10", m, p);
    }

    // ---------- B09-11 (part 1): no polling, one stream per page, own changes are not echoed back ----------
    let part1: J = {};
    const p11: string[] = [];
    {
      const tLoad = nowMs();
      const ready = await prepare();
      await sleep(500);
      const tIdle = nowMs();
      await sleep(3000);
      const idle = { P: P.requests.filter((r) => r.at >= tIdle).length, R: R.requests.filter((r) => r.at >= tIdle).length };
      const streams = { P: P.since(tLoad, "/api/events"), R: R.since(tLoad, "/api/events") };
      await P.ev(STATUS_WATCH);
      const tOwn = nowMs();
      await P.ev(`document.getElementById("Q1-evidence-0").click()`);
      await P.ev(`document.getElementById("Q1-choice-0").click()`);
      await P.ev(`document.body.removeAttribute("data-settled")`);
      await P.clickAt(`[data-focus-key="submit-Q1"]`);
      await P.waitFor(`document.body.getAttribute("data-settled")`, 3000);
      await sleep(600);
      const own = { statesInActingTab: await P.ev("window.__b09states"), acted: await P.ev(`document.getElementById("status").getAttribute("data-state")`),
        otherWindowAsked: R.since(tOwn, "/api/preview"), otherWindowBlocks: await R.blocks() };
      part1 = { ready, idleRequests: idle, streamsOpened: streams, own };
      if (!ready) p11.push("setup");
      if (idle.P !== 0 || idle.R !== 0) p11.push(`requests while idle ${JSON.stringify(idle)}`);
      if (streams.P !== 1 || streams.R !== 1) p11.push(`streams ${JSON.stringify(streams)}`);
      if ((own.statesInActingTab as string[]).includes("INVALIDATED")) p11.push(`own change echoed ${JSON.stringify(own.statesInActingTab)}`);
      if (own.otherWindowAsked < 1 || own.otherWindowBlocks !== 11) p11.push(`other window ${own.otherWindowAsked}/${own.otherWindowBlocks}`);
    }

    // ---------- B09-12: the server stops; visible pages clear at once and never repaint ----------
    {
      const ready = await prepare();
      await P.observe();
      await R.observe();
      const [cP, cR] = await t0Of([P, R]);
      const t = nowMs();
      await viewer.close();
      viewerOpen = false;
      const [hp, hr] = await watchHide([P, R], [t + cP.off, t + cR.off]);
      const m = { ready, P: { hideMs: hp.hiddenAt === null ? null : round(hp.hiddenAt - cP.off - t), reshown: hp.reshown, state: await P.state() },
        R: { hideMs: hr.hiddenAt === null ? null : round(hr.hiddenAt - cR.off - t), reshown: hr.reshown, state: await R.state() } };
      await P.shot("B09_12_demo_server_stopped.png", "/demo: 서버가 멈춘 직후 (보이는 창)");
      await R.shot("B09_12_root_server_stopped.png", "/: 서버가 멈춘 직후 (보이는 창)");
      const p: string[] = [];
      if (!ready) p.push("setup");
      for (const k of ["P", "R"] as const) {
        if (m[k].hideMs === null || m[k].hideMs > HIDE_LIMIT_MS || m[k].reshown) p.push(`${k} ${JSON.stringify(m[k])}`);
        if (m[k].state !== "OFFLINE") p.push(`${k} state ${m[k].state}`);
      }
      record("B09-12", m, p);
    }

    // ---------- B09-11 (part 2): whole run, the three viewer tabs: no exception, no console error, same-origin requests only ----------
    const tabReport = [P, H, R].map((x) => ({ tab: x.name, exceptions: x.exceptions, consoleErrors: x.consoleErrors, networkErrors: [...new Set(x.networkErrors)],
      requests: [...new Set(x.requests.map((r) => r.url.replace(origin, "<origin>").replace(/tab=[0-9a-f]{32}/, "tab=<id>")))] }));
    for (const x of tabReport) {
      if (x.exceptions.length) p11.push(`${x.tab} exceptions ${x.exceptions.join(" | ")}`);
      if (x.consoleErrors.length) p11.push(`${x.tab} console ${x.consoleErrors.join(" | ")}`);
      const other = x.requests.filter((u) => !u.startsWith("<origin>") && u !== "about:blank");
      if (other.length) p11.push(`${x.tab} foreign ${other.join(",")}`);
    }
    record("B09-11", { ...part1, tabs: tabReport }, p11);
  } finally {
    for (const x of tabs) x.close();
    bws?.close();
    foreign?.close();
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
  const all = Object.values(results);
  const evidence = { evidenceVersion: "b09-live-qa-1", tool: "tools/local-viewer/live-qa.ts (CDP over Node 24 built-ins; no npm package)", browser: product,
    hideLimitMs: HIDE_LIMIT_MS, watchMs: WATCH_MS, cycles: CYCLES, passed: all.filter((r) => r.pass).length, checks: all.length, results, screenshots: shots };
  writeFileSync(join(OUT as string, "B09_LIVE_QA.json"), JSON.stringify(evidence, null, 2) + "\n", "utf8");
  console.log(`browser ${product}; checks ${all.length}, passed ${all.filter((r) => r.pass).length}; screenshots ${shots.length}`);
  process.exitCode = all.length === 12 && all.every((r) => r.pass) ? 0 : 1;
}

await main();
