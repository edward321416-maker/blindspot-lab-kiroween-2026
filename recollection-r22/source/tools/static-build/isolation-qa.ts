// R1 static judge build (staging; ADR-0013 draft): judge isolation check in real headless Edge. Two separate Edge
// processes, each with its own new profile directory, stand for two judges on the same static build. Checks that data,
// review and rights state never cross; that a reload starts a new session without old approvals; that background and
// freeze/resume change nothing; that the page works offline once loaded and refuses to start without its trusted files;
// that invalid data (byte change, or an undeclared field with a consistent manifest) and invalid requests fail closed;
// that after a revocation no text, attribute, form value, title, accessibility name or hidden screen carries protected
// content, for both cases and both profiles; that a delayed answer is never painted, for both cases; that both cases pass
// the same rendering contract; and that nothing is stored and only same-origin GETs are made.
// The helper section below is copied verbatim from static-qa.ts. Writes only into --out. Exit 0 means all 9 checks passed.
// Run: node tools/static-build/isolation-qa.ts --out <dir>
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
  console.log("usage: node tools/static-build/isolation-qa.ts --out <dir>");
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


/** One Edge process with its own new profile directory: one judge. */
async function launch(name: string): Promise<{ tab: Tab; extra: () => Promise<Tab>; close: () => Promise<void>; product: string }> {
  const profile = mkdtempSync(join(tmpdir(), `r1-judge-${name}-`));
  const browser = spawn(EXE as string, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability", "--no-pings",
    "--disable-client-side-phishing-detection", "--metrics-recording-only", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"], { stdio: "ignore", windowsHide: true });
  let devtools = 0;
  for (let i = 0; i < 150 && devtools === 0; i++) {
    await sleep(100);
    try {
      const f = join(profile, "DevToolsActivePort");
      if (existsSync(f)) devtools = Number(readFileSync(f, "utf8").split(/\r?\n/)[0]) || 0;
    } catch {
      // still being written
    }
  }
  const version = (await (await fetch(`http://127.0.0.1:${devtools}/json/version`)).json()) as J;
  const b = new WebSocket(String(version.webSocketDebuggerUrl));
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
  const open = async (label: string, newWindow = true) => {
    const { targetId } = await bsend("Target.createTarget", { url: "about:blank", newWindow });
    return Tab.attach(devtools, String(targetId), label);
  };
  // Both tabs of a judge live in the initial window, so bringing one to the front hides the other.
  const tab = await open(name, false);
  const opened: Tab[] = [tab];
  return {
    tab, product: String(version.Browser),
    extra: async () => {
      // Same window: bringing it to the front puts the first tab in the background (document hidden).
      const t = await open(`${name}-other`, false);
      opened.push(t);
      return t;
    },
    close: async () => {
      for (const t of opened) t.close();
      b.close();
      await sleep(300);
      if (browser.exitCode === null) browser.kill();
      for (let i = 0; i < 20; i++) {
        try {
          rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          await sleep(250);
        }
      }
    },
  };
}

async function start(T: Tab, origin: string, caseId = "exh-acc-museum"): Promise<boolean> {
  await T.nav(`${origin}/`);
  if ((await T.settled("PENDING", 8000)) !== true) return false;
  if (caseId !== "arc-archive-detective") {
    await T.screen("intake");
    await T.ev(`document.body.removeAttribute("data-settled")`);
    await T.click(`[data-focus-key="case-${caseId}"]`);
    if ((await T.settled("PENDING")) !== true) return false;
  }
  return true;
}
const snapshot = async (T: Tab) => ({ settled: await T.ev(`document.body.getAttribute("data-settled")`), preview: await T.ev(`document.body.getAttribute("data-preview")`),
  q: await T.blocks("[data-q-block]"), b5: await T.blocks("#visitor-preview [data-b5-block]"), pv: await T.blocks("#pv-blocks [data-b5-block]"),
  caseTitle: await T.ev(`document.querySelector(".case-head h3")?.textContent ?? null`) });
/** Every element under a hidden screen that still carries protected text (the hidden-DOM check). */
const hiddenHits = (list: string[]) => `(() => { const L = ${JSON.stringify(list)}; const out = [];
  for (const sec of document.querySelectorAll("section[hidden]")) for (const s of L) if (sec.textContent.includes(s)) out.push(sec.id + ":" + s);
  return out; })()`;
/** Mutate a copy of the build: replace one trusted file and, if asked, update its manifest entry so the hash matches. */
function variant(dist: string, dir: string, rel: string, edit: (t: string) => string, fixManifest: boolean): void {
  cpSync(dist, dir, { recursive: true });
  const p = join(dir, "data", rel);
  const text = edit(readFileSync(p, "utf8"));
  writeFileSync(p, text);
  if (fixManifest) {
    const mp = join(dir, "data", "reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json");
    const m = JSON.parse(readFileSync(mp, "utf8"));
    m.files[rel] = createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
    writeFileSync(mp, JSON.stringify(m, null, 2) + "\n");
  }
}

async function main(): Promise<void> {
  if (EXE === undefined) {
    console.log("UI_NOT_TESTED: Edge not found");
    process.exit(2);
  }
  const work = mkdtempSync(join(tmpdir(), "r1-isolation-"));
  const dist = join(work, "dist");
  // --dist <dir>: check this prebuilt static site (for example the packaged release candidate) instead of building one.
  const prebuilt = arg("--dist");
  if (prebuilt !== undefined) cpSync(prebuilt, dist, { recursive: true });
  else build(dist);
  // A data author error that keeps every manifest hash consistent: an undeclared field in the ACC-24 record.
  variant(dist, join(work, "undeclared"), "tests/fixtures/d2_v1b/exh-acc-snapshot-v1.json",
    (t) => t.replace('"accessionStatus": "ACCESSIONED",', '"accessionStatus": "ACCESSIONED",\n        "curatorComment": "Fictional undeclared field.",'), true);
  variant(dist, join(work, "tampered"), "tests/fixtures/d2_v1b/exh-acc-register-v1.json", (t) => t.replace('"accessionStatus": "DEMO_OWNED"', '"accessionStatus": "RESTRICTED"'), false);
  const site = await serve(dist);
  const undeclared = await serve(join(work, "undeclared"));
  const tampered = await serve(join(work, "tampered"));
  const j1 = await launch("J1");
  const j2 = await launch("J2");
  const A = j1.tab;
  const B = j2.tab;
  const products = [j1.product, j2.product];
  const allTabs: Tab[] = [A, B];
  try {
    // ---------- IS-01: two separate browser profiles (two Edge processes): data, review and rights state never cross ----------
    {
      const p: string[] = [];
      const okA = await start(A, site.origin);
      const okB = await start(B, site.origin);
      const revA = await A.review();
      const revB = await B.review();
      await A.screen("change");
      const revoked = await A.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED");
      await sleep(600);
      const afterRevoke = { A: await snapshot(A), B: await snapshot(B) };
      await B.screen("change");
      const changed = await B.act(`[data-focus-key="act-SET_LEDGER_IN_SERVICE"]`, "STALE");
      await sleep(600);
      const afterChange = { A: await snapshot(A), B: await snapshot(B) };
      await A.shot("IS01_J1_revoked.png", "판정자 J1 (프로필 1): ACC-24 권리 회수 (BLOCKED)");
      await B.shot("IS01_J2_changed.png", "판정자 J2 (프로필 2): J1과 무관, 자기 세션에서 원천 변경 (STALE)", "#change-body");
      const m = { okA, okB, revA, revB, revoked, changed, afterRevoke, afterChange, products };
      if (!okA || !okB || !revA || !revB || !revoked || !changed) p.push("setup");
      if (afterRevoke.A.settled !== "BLOCKED" || afterRevoke.A.preview !== "RIGHTS_WITHHELD") p.push(`J1 ${JSON.stringify(afterRevoke.A)}`);
      if (afterRevoke.B.settled !== "CURRENT" || afterRevoke.B.q !== 2 || afterRevoke.B.b5 !== 11 || afterRevoke.B.preview !== "DEMO_PREVIEW") p.push(`J2 after J1 revoke ${JSON.stringify(afterRevoke.B)}`);
      if (afterChange.A.settled !== "BLOCKED" || afterChange.B.settled !== "STALE") p.push(`after J2 change ${JSON.stringify(afterChange)}`);
      record("IS-01", m, p);
    }

    // ---------- IS-02: reload after a revocation starts a new session: no old approval comes back ----------
    {
      const p: string[] = [];
      const ok = await start(A, site.origin);
      const fresh = await snapshot(A);
      await A.screen("visitor");
      await A.shot("IS02_reload_new_session.png", "새로 고침 뒤: 새 세션 (PENDING), 이전 검토 영수증 없음, 질문 0개", "#visitor-questions");
      const receipts = await A.ev(`document.getElementById("editorial-body").textContent.includes("데모 영수증 유효")`);
      const m = { ok, fresh, receiptsShownAsValid: receipts };
      if (!ok || fresh.settled !== "PENDING" || fresh.q !== 0 || receipts) p.push(JSON.stringify(m));
      record("IS-02", m, p);
    }

    // ---------- IS-03: background and return (another tab in front, then a frozen/resumed page): state and screen unchanged ----------
    {
      const p: string[] = [];
      await B.screen("change");
      await B.act(`[data-focus-key="act-SET_LEDGER_NOT_RECORDED"]`, "STALE");
      await B.review();
      const before = await snapshot(B);
      const reqBefore = B.requests.length;
      const other = await j2.extra();
      allTabs.push(other);
      await other.nav(`${site.origin}/`);
      // Focus emulation keeps a page "visible"; switch it off so that the tab really goes to the background.
      await B.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      await other.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      await other.send("Page.bringToFront");
      await sleep(400);
      const hiddenState = await B.ev("document.visibilityState");
      let freeze = "FROZEN_AND_RESUMED";
      try {
        await B.send("Page.setWebLifecycleState", { state: "frozen" });
        await sleep(300);
        await B.send("Page.setWebLifecycleState", { state: "active" });
      } catch (e) {
        freeze = `NOT_RUN: ${(e as Error).message}`.slice(0, 160);
      }
      await B.send("Page.bringToFront");
      await B.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await sleep(400);
      const visibleAgain = await B.ev("document.visibilityState");
      const after = await snapshot(B);
      const m = { before, hiddenState, freeze, visibleAgain, after, newRequests: B.requests.length - reqBefore };
      if (before.settled !== "CURRENT" || JSON.stringify(before) !== JSON.stringify(after) || m.newRequests !== 0) p.push(JSON.stringify(m));
      if (hiddenState !== "hidden") p.push(`the tab was not put in the background (visibilityState ${hiddenState})`);
      record("IS-03", m, p);
    }

    // ---------- IS-04: offline and reconnect ----------
    {
      const p: string[] = [];
      const reqBefore = B.requests.length;
      await B.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await B.screen("change");
      const revoked = await B.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED");
      const restored = await B.act(`[data-focus-key="act-RESTORE_RIGHTS"]`, "STALE");
      const reviewed = await B.review();
      const offlineWork = { revoked, restored, reviewed, requests: B.requests.length - reqBefore, state: await snapshot(B) };
      // Data files unreachable (the page shell still loads): the start is refused and nothing is shown.
      await B.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await B.send("Network.setBlockedURLs", { urls: ["*/data/*"] });
      await B.nav(`${site.origin}/`);
      const loadFailed = await B.settled("LOAD_FAILED", 8000);
      const failedSinks = await B.allSinks([...ACC_TEXT, ...ARC_TEXT, "EXH-11 (fictional exhibition plan)", "ARC-01 (fictional plan record)"]);
      await B.shot("IS04_data_unreachable_fail_closed.png", "신뢰 입력 파일에 접근할 수 없을 때: 시작 거부, 내용 0");
      await B.send("Network.setBlockedURLs", { urls: [] });
      const back = await start(B, site.origin);
      const m = { offlineWork, loadFailed: loadFailed === true, failedSinks, reconnectedStart: back };
      if (!revoked || !restored || !reviewed || offlineWork.requests !== 0 || offlineWork.state.settled !== "CURRENT") p.push(`offline ${JSON.stringify(offlineWork)}`);
      if (!m.loadFailed || failedSinks.hits.length || failedSinks.ax.length || failedSinks.blocks !== 0) p.push(`unreachable ${JSON.stringify(failedSinks).slice(0, 200)}`);
      if (!back) p.push("reconnect");
      record("IS-04", m, p);
    }

    // ---------- IS-05: invalid data and invalid requests fail closed ----------
    {
      const p: string[] = [];
      await A.nav(`${tampered.origin}/`);
      const tamperedFail = await A.settled("LOAD_FAILED", 8000);
      await A.nav(`${undeclared.origin}/`);
      const undeclaredFail = await A.settled("LOAD_FAILED", 8000);
      const why = await A.ev(`(async () => { const h = await import("./static-host.js");
        try { await h.loadHost(async (rel) => new Uint8Array(await (await fetch("data/" + rel, { cache: "no-store" })).arrayBuffer())); return "LOADED"; }
        catch (e) { return String(e.message); } })()`);
      await A.shot("IS05_undeclared_field_fail_closed.png", "매니페스트는 맞지만 등록부에 없는 필드: caseProblems로 시작 거부");
      const ok = await start(A, site.origin, "arc-archive-detective");
      const req = await A.ev(`(async () => { await import("./node-shims.js"); const h = await import("./static-host.js");
        const host = await h.loadHost(async (rel) => new Uint8Array(await (await fetch("data/" + rel, { cache: "no-store" })).arrayBuffer()));
        const v0 = JSON.parse(host.demo('{"action":"STATE"}').text).stateVersion;
        const cases = { invalidJson: "{not json", duplicateKey: '{"action":"STATE","action":"RESET"}', unknownAction: '{"action":"FREE_TEXT_ANSWER"}',
          extraField: '{"action":"STATE","approved":true}', unknownCase: '{"action":"SELECT_CASE","caseId":"nope-case"}', protoCase: '{"action":"SELECT_CASE","caseId":"__proto__"}',
          oversized: JSON.stringify({ action: "STATE", pad: "x".repeat(1100) }), badDigest: '{"action":"DEMO_MARK_REVIEWED","draftsDigest":"zz"}',
          badPreview: '{"scenarioId":"NOPE"}' };
        const out = {};
        for (const [k, t] of Object.entries(cases)) { const r = k === "badPreview" ? host.preview(t) : host.demo(t); out[k] = [r.status, JSON.parse(r.text).error ?? null]; }
        const v1 = JSON.parse(host.demo('{"action":"STATE"}').text).stateVersion;
        return { out, unchanged: v0 === v1 }; })()`);
      const want: Record<string, [number, string]> = { invalidJson: [400, "INVALID_JSON"], duplicateKey: [400, "INVALID_JSON"], unknownAction: [400, "UNKNOWN_ACTION"],
        extraField: [400, "UNEXPECTED_FIELDS"], unknownCase: [400, "UNKNOWN_CASE"], protoCase: [400, "UNKNOWN_CASE"], oversized: [413, "BODY_TOO_LARGE"], badDigest: [400, "BAD_DIGEST"],
        badPreview: [400, "UNKNOWN_SCENARIO"] };
      const m = { tamperedFail: tamperedFail === true, undeclaredFail: undeclaredFail === true, undeclaredReason: why, ok, requests: req };
      if (!m.tamperedFail || !m.undeclaredFail || !String(why).includes("CASE_FIELD_UNDECLARED")) p.push(`data ${JSON.stringify(m).slice(0, 300)}`);
      for (const [k, w] of Object.entries(want)) if (JSON.stringify(req.out[k]) !== JSON.stringify(w)) p.push(`${k} ${JSON.stringify(req.out[k])} != ${JSON.stringify(w)}`);
      if (!req.unchanged) p.push("rejected requests changed the state");
      record("IS-05", m, p);
    }

    // ---------- IS-06: after revocation, both cases, both profiles: no text, attribute, form value, title, AX name or hidden screen carries protected content ----------
    {
      const p: string[] = [];
      const rows: J[] = [];
      for (const [T, label] of [[A, "J1"], [B, "J2"]] as const) {
        for (const [caseId, list] of [["arc-archive-detective", ARC_TEXT], ["exh-acc-museum", ACC_TEXT]] as const) {
          await start(T, site.origin, caseId);
          await T.review();
          await T.screen("visitor");
          const before = (await T.allSinks(list)).hits.length;
          await T.screen("change");
          const revoked = await T.act(`[data-focus-key="act-REVOKE_RIGHTS"]`, "BLOCKED");
          await T.waitFor(`document.body.getAttribute("data-preview") === "RIGHTS_WITHHELD"`, 3000);
          const sinks = await T.allSinks(list);
          const hidden = await T.ev(hiddenHits(list));
          rows.push({ judge: label, caseId, before, revoked, hits: sinks.hits, legacy: sinks.legacy, ax: sinks.ax, blocks: sinks.blocks, hidden });
          if (before === 0 || !revoked || sinks.hits.length || sinks.ax.length || sinks.blocks !== 0 || hidden.length) p.push(`${label} ${caseId} ${JSON.stringify(rows.at(-1)).slice(0, 200)}`);
        }
      }
      await B.screen("visitor");
      await B.shot("IS06_J2_museum_revoked_all_sinks_clean.png", "J2 박물관 사례 회수: 모든 출력 경로에서 보호 텍스트 0", "#visitor-preview");
      record("IS-06", { rows }, p);
    }

    // ---------- IS-07: an answer computed before a change is never painted, for both cases (shipped modules, real Edge) ----------
    {
      const p: string[] = [];
      const rows: J[] = [];
      for (const [caseId, list] of [["arc-archive-detective", ARC_TEXT], ["exh-acc-museum", ACC_TEXT]] as const) {
        const r = await A.ev(`(async () => {
          await import("./node-shims.js"); const host = await import("./static-host.js"); const render = await import("./viewer/demo-render.js");
          const h = await host.loadHost(async (rel) => new Uint8Array(await (await fetch("data/" + rel, { cache: "no-store" })).arrayBuffer()));
          h.demo(JSON.stringify({ action: "SELECT_CASE", caseId: ${JSON.stringify(caseId)} }));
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
          const ch = JSON.parse(h.demo('{"action":"SET_LEDGER_IN_SERVICE"}').text);
          const rv = JSON.parse(h.demo('{"action":"REVOKE_RIGHTS"}').text);
          await ctl.serverSignal(rv.stateVersion);
          const heldCount = held.length; for (const f of held.splice(0)) f(); await pending;
          for (let i = 0; i < 50 && regions.status.getAttribute("data-state") !== "BLOCKED"; i++) await new Promise((r) => setTimeout(r, 20));
          const text = Object.values(regions).map((n) => n.textContent).join(" ");
          return { before, heldCount, changeVersion: ch.stateVersion, final: regions.status.getAttribute("data-state"), after: regions.questions.querySelectorAll("[data-q-block]").length,
            leaks: ${JSON.stringify(list)}.filter((x) => text.includes(x)) };
        })()`);
        rows.push({ caseId, ...r });
        if (r.before !== 2 || r.heldCount !== 1 || r.final !== "BLOCKED" || r.after !== 0 || r.leaks.length) p.push(`${caseId} ${JSON.stringify(r)}`);
      }
      record("IS-07", { rows }, p);
    }

    // ---------- IS-08: both cases pass the same unchanged rendering contract (client validator) and render the same structure ----------
    {
      const p: string[] = [];
      const r = await A.ev(`(async () => {
        await import("./node-shims.js"); const host = await import("./static-host.js"); const render = await import("./viewer/demo-render.js");
        const h = await host.loadHost(async (rel) => new Uint8Array(await (await fetch("data/" + rel, { cache: "no-store" })).arrayBuffer()));
        const out = {};
        for (const caseId of ["arc-archive-detective", "exh-acc-museum"]) {
          h.demo(JSON.stringify({ action: "SELECT_CASE", caseId }));
          const s = JSON.parse(h.demo('{"action":"STATE"}').text);
          const v = JSON.parse(h.demo(JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: s.draftsDigest })).text);
          out[caseId] = { valid: render.validateDemoView(v), questions: v.questions.length, options: v.questions.map((q) => q.options.length), blocks: v.b5.blocks.length,
            blockKinds: v.b5.blocks.map((b) => b.kind).join(","), receipts: v.receipts.length, flags: [v.demoOnly, v.humanReviewed, v.publishable, v.historicalTruthVerified] };
        }
        return out; })()`);
      const a = r["arc-archive-detective"];
      const e = r["exh-acc-museum"];
      for (const [k, x] of Object.entries(r) as [string, J][]) {
        if (!x.valid.ok || x.questions !== 2 || JSON.stringify(x.options) !== "[3,3]" || x.blocks !== 11 || x.receipts !== 2 || JSON.stringify(x.flags) !== "[true,false,false,false]") p.push(`${k} ${JSON.stringify(x)}`);
      }
      if (a.blockKinds !== e.blockKinds) p.push("block structure differs");
      record("IS-08", r, p);
    }

    // ---------- IS-09: both profiles, whole run: no storage, no cookie, no exception or console error, same-origin GETs only ----------
    {
      const p: string[] = [];
      const storage = [];
      for (const T of [A, B]) {
        await start(T, site.origin);
        storage.push({ tab: T.name, ...(await T.ev(`(async () => ({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie, idb: (await indexedDB.databases()).length }))()`)) });
      }
      const origins = [site.origin, undeclared.origin, tampered.origin];
      const report = allTabs.map((x) => ({ tab: x.name, exceptions: x.exceptions, consoleErrors: x.consoleErrors.filter((c) => !/ERR_BLOCKED_BY_CLIENT|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(c)),
        methods: [...new Set(x.requests.map((q) => q.method))], foreign: x.requests.filter((q) => !origins.some((o) => q.url.startsWith(o)) && q.url !== "about:blank").map((q) => q.url) }));
      for (const s of storage) if (s.local !== 0 || s.session !== 0 || s.cookie !== "" || s.idb !== 0) p.push(`storage ${JSON.stringify(s)}`);
      for (const x of report) {
        if (x.exceptions.length) p.push(`${x.tab} exceptions ${x.exceptions.join(" | ").slice(0, 200)}`);
        if (x.consoleErrors.length) p.push(`${x.tab} console ${x.consoleErrors.join(" | ").slice(0, 200)}`);
        if (x.foreign.length) p.push(`${x.tab} foreign ${x.foreign.join(",")}`);
        if (x.methods.some((mm) => mm !== "GET")) p.push(`${x.tab} methods ${x.methods.join(",")}`);
      }
      const served = [...site.log, ...undeclared.log, ...tampered.log];
      if (served.some((r) => r.method !== "GET")) p.push("non-GET request served");
      record("IS-09", { storage, tabs: report, requestsServed: served.length }, p);
    }
  } finally {
    await j1.close();
    await j2.close();
    for (const s of [site, undeclared, tampered]) s.server.close();
    rmSync(work, { recursive: true, force: true });
  }
  const all = Object.values(results);
  writeFileSync(join(OUT as string, "R1_ISOLATION_QA.json"), JSON.stringify({ evidenceVersion: "r1-isolation-qa-1", browsers: products, passed: all.filter((r) => r.pass).length,
    checks: all.length, results, screenshots: shots }, null, 2) + "\n", "utf8");
  console.log(`browsers ${products.join(" / ")}; checks ${all.length}, passed ${all.filter((r) => r.pass).length}; screenshots ${shots.length}`);
  process.exitCode = all.length === 9 && all.every((r) => r.pass) ? 0 : 1;
}

await main();
