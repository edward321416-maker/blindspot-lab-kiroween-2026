// D2-V0 real-browser QA (ADR-0008): drives the locally installed Microsoft Edge (or Chrome) in headless mode over the
// Chrome DevTools Protocol with Node 24 built-ins only (child_process, fetch, WebSocket). No npm package, no download.
// The browser gets a throwaway profile, a dead proxy for every non-loopback host and a resolver that only knows
// 127.0.0.1, so it cannot reach the network. Checks the browser layer of the 24 frozen cases and writes
// reports/evidence/D2_V0_BROWSER_QA.json. Screenshots go to --out <dir> (outside the repository).
// Run: node tools/local-viewer/browser-qa.ts --out <dir>
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "../../viewer/render.js";
import { CSP, REPO_ROOT, startViewer } from "./server.ts";

type Json = Record<string, any>;
const CASES = JSON.parse(readFileSync(join(REPO_ROOT, "tests/fixtures/d2_v0/D2_V0_CASES.json"), "utf8")) as { api: Json; ui: Json; cases: { id: string; expect: Json }[] };
const X = (id: string): Json => (CASES.cases.find((c) => c.id === id) as { expect: Json }).expect;
const outArg = process.argv.indexOf("--out");
const OUT = outArg > 0 ? process.argv[outArg + 1] : join(tmpdir(), "d2v0-shots");
mkdirSync(OUT, { recursive: true });
const BROWSERS = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const results: Record<string, { pass: boolean; measured: Json; problems: string[] }> = {};
function record(id: string, measured: Json, problems: string[]): void {
  const prev = results[id];
  results[id] = prev === undefined ? { pass: problems.length === 0, measured, problems }
    : { pass: prev.pass && problems.length === 0, measured: { ...prev.measured, ...measured }, problems: [...prev.problems, ...problems] };
}

class Cdp {
  private ws: WebSocket;
  private id = 0;
  private waiters = new Map<number, { ok: (v: Json) => void; fail: (e: Error) => void }>();
  private listeners = new Map<string, ((p: Json) => void)[]>();
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data)) as Json;
      if (m.id !== undefined) {
        const w = this.waiters.get(m.id);
        this.waiters.delete(m.id);
        if (m.error !== undefined) w?.fail(new Error(`${m.error.message}`));
        else w?.ok(m.result);
      } else for (const f of this.listeners.get(m.method) ?? []) f(m.params);
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, fail) => {
      ws.addEventListener("open", () => ok(), { once: true });
      ws.addEventListener("error", () => fail(new Error("CDP connect failed")), { once: true });
    });
    return new Cdp(ws);
  }
  send(method: string, params: Json = {}): Promise<Json> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.waiters.set(id, { ok, fail }));
  }
  on(method: string, f: (p: Json) => void): void {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), f]);
  }
  close(): void {
    this.ws.close();
  }
}

async function main(): Promise<void> {
  const exe = BROWSERS.find((p) => existsSync(p));
  if (exe === undefined) {
    console.log("UI_NOT_TESTED: no local Chromium-family browser found");
    process.exit(2);
  }
  const viewer = await startViewer();
  const origin = viewer.origin;
  const profile = mkdtempSync(join(tmpdir(), "d2v0-profile-"));
  const flags = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps",
    "--disable-domain-reliability", "--disable-client-side-phishing-detection", "--no-pings", "--metrics-recording-only",
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection,msEdgeShopping",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"];
  const browser = spawn(exe, flags, { stdio: "ignore", windowsHide: true });
  const shots: { file: string; sha256: string; caseIds: string[] }[] = [];
  let cdp: Cdp | null = null;
  try {
    // DevTools endpoint from the throwaway profile (the port is chosen by the browser).
    let devPort = 0;
    for (let i = 0; i < 100 && devPort === 0; i++) {
      await sleep(100);
      const f = join(profile, "DevToolsActivePort");
      try {
        if (existsSync(f)) devPort = Number(readFileSync(f, "utf8").split(/\r?\n/)[0]) || 0;
      } catch {
        // the browser is still writing the file (EBUSY); retry
      }
    }
    if (devPort === 0) throw new Error("browser did not expose a DevTools port");
    const version = (await (await fetch(`http://127.0.0.1:${devPort}/json/version`)).json()) as Json;
    const pages = (await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json()) as Json[];
    const page = pages.find((p) => p.type === "page");
    if (page === undefined) throw new Error("no page target");
    cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    const c = cdp;
    const phase = { name: "A", exceptions: [] as Json[], consoleErrors: [] as string[], csp: [] as string[], requests: [] as string[] };
    const phaseB = { exceptions: [] as Json[], consoleErrors: [] as string[] };
    const docHeaders: Json[] = [];
    c.on("Runtime.exceptionThrown", (p) => (phase.name === "A" ? phase.exceptions : phaseB.exceptions).push(p.exceptionDetails?.text ?? "exception"));
    const consoleError = (text: string, url: string) => {
      if (/favicon\.ico/.test(url) || /favicon\.ico/.test(text)) return;
      if (phase.name === "A") {
        phase.consoleErrors.push(text);
        if (/Content Security Policy/i.test(text)) phase.csp.push(text);
      } else phaseB.consoleErrors.push(text);
    };
    c.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") consoleError((p.args ?? []).map((a: Json) => a.value ?? a.description ?? "").join(" "), "");
    });
    c.on("Log.entryAdded", (p) => {
      if (p.entry?.level === "error") consoleError(String(p.entry.text ?? ""), String(p.entry.url ?? ""));
    });
    c.on("Network.requestWillBeSent", (p) => {
      if (phase.name === "A") phase.requests.push(String(p.request?.url ?? ""));
    });
    c.on("Network.responseReceived", (p) => {
      if (p.type === "Document") docHeaders.push({ url: p.response.url, status: p.response.status, headers: p.response.headers });
    });
    for (const d of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "Accessibility.enable"]) await c.send(d);
    await c.send("Network.setCacheDisabled", { cacheDisabled: true });
    // One permanent dispatcher for intercepted requests; each check installs its own handler for its duration.
    let onPaused: (ev: Json) => Promise<void> | void = () => undefined;
    c.on("Fetch.requestPaused", (ev) => {
      Promise.resolve(onPaused(ev)).catch(() => undefined);
    });

    const evaluate = async (expression: string): Promise<any> => {
      const r = await c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails !== undefined) throw new Error(`evaluate failed: ${r.exceptionDetails.text}`);
      return r.result?.value;
    };
    const waitFor = async (expression: string, ms = 8000): Promise<any> => {
      for (let t = 0; t < ms; t += 50) {
        const v = await evaluate(expression);
        if (v) return v;
        await sleep(50);
      }
      throw new Error(`timeout waiting for ${expression}`);
    };
    const navigate = async (url: string): Promise<Json> => {
      const loaded = new Promise<void>((ok) => c.on("Page.loadEventFired", () => ok()));
      const r = await c.send("Page.navigate", { url });
      if (r.errorText === undefined) await Promise.race([loaded, sleep(8000)]);
      return r;
    };
    const viewport = async (width: number, height: number, mobile: boolean) =>
      c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    const click = async (selector: string): Promise<void> => {
      const box = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
        e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
      if (box === null || box.w === 0 || box.h === 0) throw new Error(`not clickable: ${selector}`);
      for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    };
    const key = async (k: "Tab" | "Enter"): Promise<void> => {
      const code = k === "Tab" ? 9 : 13;
      await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, ...(k === "Enter" ? { text: "\r" } : {}) });
      await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
    };
    const settled = async (): Promise<string> => waitFor(`document.body.getAttribute("data-settled")`);
    const choose = async (id: string): Promise<string> => {
      await evaluate(`document.body.removeAttribute("data-settled")`);
      await click("#nav-change");
      await click(`button[data-scenario="${id}"]`);
      return settled();
    };
    const blocks = () => evaluate(`document.querySelectorAll("#preview-blocks [data-b5-block]").length`);
    const shot = async (file: string, caseIds: string[]): Promise<void> => {
      const r = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      const buf = Buffer.from(r.data as string, "base64");
      writeFileSync(join(OUT, file), buf);
      shots.push({ file, sha256: sha(buf), caseIds });
    };
    const bodyText = () => evaluate(`document.body.textContent`);
    const media = () => evaluate(`document.querySelectorAll("img,video,audio,iframe,object,embed,source,picture,script:not([src])").length`);
    const forbiddenButtons = () => evaluate(`[...document.querySelectorAll("button")].map((b) => b.textContent).filter((t) => ${JSON.stringify(CASES.ui.forbiddenButtonWords)}.some((w) => t.includes(w))).length`);

    // ---------------- Phase A: normal use (U06 counters cover this phase) ----------------
    await viewport(1280, 800, false);
    await navigate(`${origin}/`);
    const firstState = await settled();
    const servedCsp = docHeaders.find((d) => d.url === `${origin}/`)?.headers["content-security-policy"] ?? docHeaders.find((d) => d.url === `${origin}/`)?.headers["Content-Security-Policy"];
    const baselineTexts: string[] = await evaluate(`[...document.querySelectorAll("#preview-blocks [data-b5-block]")].map((n) => n.textContent)`);

    for (const id of ["T01", "T02", "T03", "T04", "T05", "T06"]) {
      const e = X(id);
      const state = await choose(e.scenarioId);
      const p: string[] = [];
      const n = await blocks();
      if (state !== e.kind) p.push(`state ${state} != ${e.kind}`);
      if (n !== e.browserRenderedBlocks) p.push(`blocks ${n} != ${e.browserRenderedBlocks}`);
      const text: string = await bodyText();
      for (const s of (e.domExcludes as string[] | undefined) ?? []) if (text.includes(s)) p.push(`DOM shows ${s}`);
      const quoteLabels = await evaluate(`[...document.querySelectorAll("#preview-blocks .quote-label")].filter((n) => n.textContent === ${JSON.stringify(CASES.ui.quoteLabel)}).length`);
      if (e.browserQuoteLabels !== undefined && quoteLabels !== e.browserQuoteLabels) p.push(`quote labels ${quoteLabels}`);
      if (e.previewExcludesBaselineDisplay === true) {
        const pv: string = await evaluate(`document.getElementById("preview-blocks").textContent`);
        for (const s of baselineTexts) if (s.length > 0 && pv.includes(s)) p.push("stale baseline text in preview");
      }
      if (e.noMediaElements === true && (await media()) !== 0) p.push("media element present");
      if (e.noApprovalControl === true && (await forbiddenButtons()) !== 0) p.push("approval-like control present");
      const status: string = await evaluate(`document.getElementById("status").textContent`);
      await click("#nav-preview");
      await shot(`D2V0_${e.scenarioId}_1280.png`, [id]);
      record(id, { scenarioId: e.scenarioId, state, renderedBlocks: n, quoteLabels, status }, p);
    }

    // U03 desktop navigation.
    {
      const e = X("U03");
      const p: string[] = [];
      const nav = await evaluate(`document.querySelectorAll("nav.screens button").length`);
      const sc = await evaluate(`document.querySelectorAll("button[data-scenario]").length`);
      if (nav !== e.navButtons) p.push(`nav ${nav}`);
      if (sc !== e.scenarioButtons) p.push(`scenario buttons ${sc}`);
      const seen: Json = {};
      for (const s of ["intake", "queue", "preview", "change"]) {
        await click(`#nav-${s}`);
        const ok = await evaluate(`(() => ["intake","queue","preview","change"].every((x) => (document.getElementById("screen-" + x).hidden === (x !== "${s}")))
          && document.getElementById("nav-${s}").getAttribute("aria-current") === "page")()`);
        seen[s] = ok;
        if (!ok) p.push(`screen ${s} not exclusive`);
      }
      const state = await choose("BASELINE_QUOTE");
      const n = await blocks();
      await click("#nav-intake");
      const intake: string = await evaluate(`document.getElementById("intake-cards").textContent`);
      for (const s of ["ARC-01 (fictional plan record)", "ARC-02 (fictional ledger record)", "PLAN", "PROPOSED", "LEDGER", "NOT_RECORDED"]) if (!intake.includes(s)) p.push(`intake lacks ${s}`);
      await shot("D2V0_screen_intake_1280.png", ["U03"]);
      await click("#nav-queue");
      await shot("D2V0_screen_queue_1280.png", ["U03"]);
      await click("#nav-change");
      await shot("D2V0_screen_change_1280.png", ["U03"]);
      if (state !== "DEMO_PREVIEW" || n !== e.baselineRenderedBlocks) p.push(`baseline ${state}/${n}`);
      record("U03", { navButtons: nav, scenarioButtons: sc, screens: seen, baselineRenderedBlocks: n }, p);
    }

    // U04 keyboard only, from a fresh load.
    {
      const e = X("U04");
      const p: string[] = [];
      await navigate(`${origin}/`);
      await settled();
      const reached = new Set<string>();
      const outlines: Json = {};
      const ident = `(() => { const a = document.activeElement; if (!a) return null; if (a.dataset && a.dataset.scenario) return "scenario:" + a.dataset.scenario;
        if (a.id && a.id.startsWith("nav-")) return "nav:" + a.id.slice(4); return a.tagName.toLowerCase() + (a.id ? "#" + a.id : ""); })()`;
      const outline = `(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth); })()`;
      let tabs = 0;
      let enteredChange = false;
      while (tabs < e.maxTabs) {
        await key("Tab");
        tabs++;
        const who: string | null = await evaluate(ident);
        if (who === null) continue;
        if (who.startsWith("nav:") || who.startsWith("scenario:")) {
          reached.add(who);
          outlines[who] = await evaluate(outline);
        }
        if (who === "nav:change" && !enteredChange) {
          await key("Enter");
          enteredChange = true;
        }
        if ((e.reachable as string[]).every((r) => reached.has(r))) break;
      }
      for (const r of e.reachable as string[]) if (!reached.has(r)) p.push(`not reached ${r}`);
      for (const [k, w] of Object.entries(outlines)) if ((w as number) < e.minOutlineWidthPx) p.push(`weak focus ${k} ${w}`);
      // Move focus back to the scenario button by keyboard and activate it with Enter.
      let guard = 0;
      while ((await evaluate(ident)) !== `scenario:${e.enterScenario}` && guard++ < e.maxTabs) await key("Tab");
      await evaluate(`document.body.removeAttribute("data-settled")`);
      await key("Enter");
      const state = await settled();
      if (state !== e.enterKind) p.push(`Enter gave ${state}`);
      const hidden = await evaluate(`[...document.querySelectorAll("nav.screens button, #screen-change button")].filter((b) => b.disabled || b.offsetWidth === 0 || b.offsetHeight === 0).length`);
      if (hidden !== 0) p.push(`${hidden} primary controls hidden or disabled`);
      record("U04", { tabs, reached: [...reached], outlineWidths: outlines, enterState: state }, p);
    }

    // U05 live region and semantics.
    {
      const e = X("U05");
      const p: string[] = [];
      const sem = await evaluate(`(() => { const s = document.getElementById("status"); return { role: s.getAttribute("role"), live: s.getAttribute("aria-live"),
        atomic: s.getAttribute("aria-atomic"), lang: document.documentElement.lang, h1: document.querySelectorAll("h1").length,
        unnamed: [...document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") || b.textContent).trim() === "").length }; })()`);
      if (sem.role !== e.liveRole || sem.live !== e.ariaLive || sem.atomic !== e.ariaAtomic) p.push("live region attributes");
      if (sem.lang !== e.htmlLang || sem.h1 !== e.h1Count || sem.unnamed !== 0) p.push("document semantics");
      const announced: Json = {};
      for (const [kind, word] of Object.entries(e.announces as Json)) {
        const sid = kind === "BLOCKED" ? "REVOKE_RIGHTS" : kind === "NEEDS_REVIEW" ? "RESTORE_RIGHTS" : "BASELINE_QUOTE";
        await choose(sid);
        const t: string = await evaluate(`document.getElementById("status").textContent`);
        announced[kind] = t;
        if (!t.includes(word as string)) p.push(`status for ${kind} lacks ${word}`);
      }
      const ax = await c.send("Accessibility.getFullAXTree");
      const statusNodes = (ax.nodes as Json[]).filter((n) => n.role?.value === "status").length;
      if (e.axTreeHasStatusRole && statusNodes < 1) p.push("no status role in AX tree");
      const contrast = await evaluate(`(() => { const rgb = (s) => s.match(/\\d+(\\.\\d+)?/g).slice(0, 3).map(Number);
        const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const ratio = (el) => { const s = getComputedStyle(el); const a = lum(rgb(s.color)), b = lum(rgb(s.backgroundColor === "rgba(0, 0, 0, 0)" ? getComputedStyle(document.body).backgroundColor : s.backgroundColor));
          return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100; };
        return { body: ratio(document.body), status: ratio(document.getElementById("status")) }; })()`);
      record("U05", { semantics: sem, announced, axStatusNodes: statusNodes, measuredContrastInfoOnly: contrast }, p);
    }

    // U01 / U02 narrow viewports.
    for (const id of ["U01", "U02"]) {
      const e = X(id);
      const p: string[] = [];
      await viewport(e.width, e.height, true);
      await navigate(`${origin}/`);
      await settled();
      const widths: Json = {};
      for (const sid of e.scenarios as string[]) {
        await choose(sid);
        for (const s of ["intake", "queue", "preview", "change"]) {
          await click(`#nav-${s}`);
          const w = await evaluate(`Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)`);
          widths[`${sid}/${s}`] = w;
          if (w > e.maxScrollWidth) p.push(`overflow ${sid}/${s} ${w}`);
        }
        await click("#nav-preview");
        if (e.statusVisible === true) {
          const vis = await evaluate(`(() => { const r = document.getElementById("status").getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 0.5; })()`);
          if (!vis) p.push("status not visible");
        }
        await shot(`D2V0_${sid}_${e.width}.png`, [id]);
      }
      record(id, { viewport: [e.width, e.height], scrollWidths: widths }, p);
    }
    await viewport(1280, 800, false);

    // U06: close phase A and evaluate its counters.
    phase.name = "B";
    {
      const e = X("U06");
      const p: string[] = [];
      const foreign = phase.requests.filter((u) => !u.startsWith(`${origin}/`) && !u.startsWith("data:") && u !== "about:blank");
      if (phase.exceptions.length !== e.exceptions) p.push(`exceptions ${phase.exceptions.length}`);
      if (phase.csp.length !== e.cspViolationsExcludingFavicon) p.push(`csp ${phase.csp.length}`);
      if (phase.consoleErrors.length !== e.consoleErrorsExcludingFavicon) p.push(`console errors ${phase.consoleErrors.length}`);
      if (foreign.length !== 0) p.push(`foreign requests ${foreign.join(",")}`);
      if (servedCsp !== CSP || CSP !== CASES.api.csp) p.push("served CSP differs from the frozen policy");
      record("U06", { exceptions: phase.exceptions, consoleErrors: phase.consoleErrors, cspViolations: phase.csp, requests: [...new Set(phase.requests.map((u) => u.replace(origin, "<origin>")))],
        servedCspMatches: servedCsp === CSP, firstState }, p);
      record("S04", { onlySameOriginRequests: foreign.length === 0 }, foreign.length === 0 ? [] : ["foreign request"]);
    }

    // ---------------- Phase B: adversarial (interception and tampering) ----------------
    await navigate(`${origin}/`);
    await settled();
    type Tamper = (r: Json) => Json;
    const redigest = (r: Json): Json => {
      const { responseDigest: _d, ...body } = r;
      return { ...r, responseDigest: createHash("sha256").update(canonicalJson(body), "utf8").digest("hex") };
    };
    const withTamper = async (t: Tamper): Promise<{ state: string; n: number; created: number; pwned: unknown }> => {
      await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/preview", requestStage: "Response" }] });
      onPaused = async (ev: Json) => {
        const b = await c.send("Fetch.getResponseBody", { requestId: ev.requestId });
        const text = b.base64Encoded ? Buffer.from(b.body, "base64").toString("utf8") : b.body;
        const tampered = Buffer.from(JSON.stringify(t(JSON.parse(text))), "utf8").toString("base64");
        await c.send("Fetch.fulfillRequest", { requestId: ev.requestId, responseCode: 200, responseHeaders: ev.responseHeaders, body: tampered });
      };
      try {
        const state = await choose("BASELINE_QUOTE");
        return { state, n: await blocks(), created: await evaluate(`document.querySelectorAll("img,script:not([src]),iframe").length`), pwned: await evaluate(`window.__d2pwned`) };
      } finally {
        await c.send("Fetch.disable");
        onPaused = () => undefined;
      }
    };
    const s02 = X("S02");
    const tampers: Record<string, Tamper> = {
      UNKNOWN_BLOCK_KIND: (r) => redigest({ ...r, blocks: r.blocks.map((b: Json, i: number) => (i === 0 ? { ...b, kind: "html-panel" } : b)) }),
      EXTRA_DISPLAY_FIELD: (r) => redigest({ ...r, blocks: r.blocks.map((b: Json, i: number) => (i === 5 ? { ...b, display: { ...b.display, note: "Same harbour line" } } : b)) }),
      NON_STRING_DISPLAY: (r) => redigest({ ...r, blocks: r.blocks.map((b: Json, i: number) => (i === 2 ? { ...b, display: { text: 7 } } : b)) }),
    };
    for (const [name, t] of Object.entries(tampers)) {
      const o = await withTamper(t);
      record("S02", { [name]: o }, o.state === s02.clientState && o.n === s02.renderedBlocks ? [] : [`${name} ${o.state}/${o.n}`]);
    }
    const quoteTamper = (q: string): Tamper => (r) => redigest({ ...r, blocks: r.blocks.map((b: Json, i: number) => (i === 5 ? { ...b, display: { ...b.display, quote: q } } : b)) });
    {
      const e = X("S03");
      const o = await withTamper(quoteTamper(e.payload));
      record("S03", { payload: o }, o.state === e.clientState && o.n === 0 && o.created === 0 && o.pwned === undefined ? [] : [`payload ${JSON.stringify(o)}`]);
    }
    {
      const e = X("S04");
      const o = await withTamper(quoteTamper(e.tamperDisplayUrl));
      const m = await media();
      record("S04", { urlTamper: o, mediaElements: m }, o.state === e.clientState && o.n === 0 && m === 0 ? [] : [`url ${JSON.stringify(o)}`]);
    }
    {
      const e = X("L04");
      for (const [name, t] of Object.entries({ RESPONSE_DIGEST: (r: Json) => ({ ...r, responseDigest: "0".repeat(64) }), API_VERSION: (r: Json) => redigest({ ...r, apiVersion: "d2-v0-0" }) })) {
        const o = await withTamper(t);
        record("L04", { [`browser_${name}`]: o }, o.state === e.clientState && o.n === 0 ? [] : [`${name} ${o.state}/${o.n}`]);
      }
    }

    // L02 and L01 with requests held at the network layer.
    {
      const held: Json[] = [];
      await choose("BASELINE_QUOTE");
      const before = await blocks();
      await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/preview", requestStage: "Request" }] });
      onPaused = (ev: Json) => {
        held.push(ev);
      };
      await evaluate(`document.body.removeAttribute("data-settled")`);
      await click("#nav-change");
      await click('button[data-scenario="REVOKE_RIGHTS"]');
      for (let i = 0; i < 100 && held.length === 0; i++) await sleep(20);
      const whilePending = { blocks: await blocks(), state: await evaluate(`document.getElementById("status").getAttribute("data-state")`) };
      const e2 = X("L02");
      record("L02", { blocksBefore: before, whilePending }, before === 11 && whilePending.blocks === e2.renderedBlocksWhilePending && whilePending.state === e2.statusWhilePending ? [] : [`pending ${JSON.stringify(whilePending)}`]);
      await c.send("Fetch.continueRequest", { requestId: held.shift()?.requestId });
      await settled();
      // L01: BASELINE held, then REVOKE released first; the late BASELINE must not repaint.
      const e1 = X("L01");
      await evaluate(`document.body.removeAttribute("data-settled")`);
      await click(`button[data-scenario="${e1.first}"]`);
      for (let i = 0; i < 100 && held.length === 0; i++) await sleep(20);
      const firstReq = held.shift();
      await click(`button[data-scenario="${e1.second}"]`);
      for (let i = 0; i < 100 && held.length === 0; i++) await sleep(20);
      const secondReq = held.shift();
      await c.send("Fetch.continueRequest", { requestId: secondReq?.requestId });
      const s1 = await settled();
      try {
        await c.send("Fetch.continueRequest", { requestId: firstReq?.requestId });
      } catch {
        // The page already aborted the older request; nothing to continue.
      }
      await sleep(600);
      const final = { state: await evaluate(`document.getElementById("status").getAttribute("data-state")`), blocks: await blocks(), settled: s1 };
      await c.send("Fetch.disable");
      onPaused = () => undefined;
      record("L01", final, final.state === e1.finalKind && final.blocks === e1.finalRenderedBlocks ? [] : [`final ${JSON.stringify(final)}`]);
    }

    // L03 browser storage after the whole session.
    {
      const e = X("L03");
      const st = await evaluate(`(async () => ({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie,
        workers: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0, caches: (await caches.keys()).length }))()`);
      const noStore = docHeaders.filter((d) => d.url.startsWith(origin)).every((d) => (d.headers["cache-control"] ?? d.headers["Cache-Control"]) === e.cacheControl);
      record("L03", { storage: st, documentsNoStore: noStore }, st.local === 0 && st.session === 0 && st.cookie === "" && st.workers === 0 && st.caches === 0 && noStore ? [] : ["storage or cache"]);
    }

    // S05: the same server under another host name never serves the app (DNS-rebinding shape).
    {
      const e = X("S05");
      const p: string[] = [];
      const out: Json = {};
      for (const host of e.browserForeignHostNotServed as string[]) {
        const nav = await navigate(`http://${host}:${viewer.port}/`);
        const appShown = nav.errorText === undefined ? await evaluate(`document.getElementById("status") !== null`) : false;
        const status = docHeaders.filter((d) => d.url.startsWith(`http://${host}:`)).map((d) => d.status);
        out[host] = { navigationError: nav.errorText ?? null, documentStatus: status, appShown };
        if (appShown) p.push(`${host} served the app`);
      }
      record("S05", { browser: out }, p);
    }
    record("U06", { phaseB_exceptions: phaseB.exceptions, phaseB_consoleErrors: phaseB.consoleErrors }, phaseB.exceptions.length === 0 ? [] : ["exception during adversarial phase"]);
    await navigate("about:blank");

    const browserVersion = { product: version.Browser, protocol: version["Protocol-Version"] };
    const ids = CASES.cases.map((x) => x.id);
    const evidence = {
      evidenceVersion: "d2-v0-browser-1",
      tool: "tools/local-viewer/browser-qa.ts (Chrome DevTools Protocol over Node 24 built-ins; no npm package)",
      browser: { executable: exe.split("\\").pop(), ...browserVersion, headless: true, isolation: ["throwaway profile", "dead proxy for non-loopback", "resolver knows only 127.0.0.1"] },
      note: "Browser-layer checks of the frozen D2-V0 cases. Ports and timings are omitted. Screenshots are kept outside the repository; their SHA-256 is listed.",
      results: Object.fromEntries(ids.filter((i) => results[i] !== undefined).map((i) => [i, results[i]])),
      browserCasesWithoutBrowserLayer: ids.filter((i) => results[i] === undefined),
      screenshots: shots,
    };
    const scrub = (s: string): string => s.replaceAll(origin, "<origin>").replaceAll(`127.0.0.1:${viewer.port}`, "127.0.0.1:<port>")
      .replaceAll(`localhost:${viewer.port}`, "localhost:<port>");
    const text = JSON.stringify(evidence, (_k, val) => (typeof val === "string" ? scrub(val) : val), 2) + "\n";
    writeFileSync(join(REPO_ROOT, "reports/evidence/D2_V0_BROWSER_QA.json"), text, "utf8");
    const passed = Object.values(results).filter((r) => r.pass).length;
    console.log(`browser ${browserVersion.product}; cases with browser checks ${Object.keys(results).length}, passed ${passed}`);
    for (const [k, r] of Object.entries(results)) console.log(`${k} ${r.pass ? "PASS" : "FAIL"} ${r.problems.join(" | ")}`);
    console.log(`screenshots: ${shots.length} in ${OUT}`);
  } finally {
    try {
      await cdp?.send("Browser.close");
    } catch {
      // already closed
    }
    cdp?.close();
    await sleep(500);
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
}

await main();
