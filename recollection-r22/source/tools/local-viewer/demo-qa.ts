// D2-V1A real-browser QA (ADR-0009): installed Edge, headless, Chrome DevTools Protocol over Node 24 built-ins only.
// Same isolation as the D2-V0 QA (throwaway profile, dead proxy, resolver that only knows 127.0.0.1). Checks the
// browser layer of the frozen D2-V1A cases, captures screenshots and prints a Korean visual QA PDF with Page.printToPDF.
// Run: node tools/local-viewer/demo-qa.ts --out <dir>      (writes reports/evidence/D2_V1A_BROWSER_QA.json)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalJson } from "../../viewer/render.js";
import { CSP, REPO_ROOT, startViewer } from "./server.ts";

type J = Record<string, any>;
const CASES = JSON.parse(readFileSync(join(REPO_ROOT, "tests/fixtures/d2_v1a/D2_V1A_CASES.json"), "utf8")) as { contract: J; cases: { id: string; title: string; browser?: J }[] };
const B = (id: string): J => (CASES.cases.find((c) => c.id === id)?.browser ?? {}) as J;
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : join(tmpdir(), "d2v1a-shots");
mkdirSync(OUT, { recursive: true });
const EXE = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => existsSync(p));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const results: Record<string, { pass: boolean; measured: J; problems: string[] }> = {};
const record = (id: string, measured: J, problems: string[]) => {
  const p = results[id];
  results[id] = p === undefined ? { pass: problems.length === 0, measured, problems } : { pass: p.pass && problems.length === 0, measured: { ...p.measured, ...measured }, problems: [...p.problems, ...problems] };
};

class Cdp {
  private id = 0;
  private wait = new Map<number, (m: J) => void>();
  private on = new Map<string, ((p: J) => void)[]>();
  private ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data)) as J;
      if (m.id !== undefined) {
        this.wait.get(m.id)?.(m);
        this.wait.delete(m.id);
      } else for (const f of this.on.get(m.method) ?? []) f(m.params);
    });
  }
  send(method: string, params: J = {}): Promise<J> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.wait.set(id, (m) => (m.error ? fail(new Error(m.error.message)) : ok(m.result))));
  }
  listen(method: string, f: (p: J) => void): void {
    this.on.set(method, [...(this.on.get(method) ?? []), f]);
  }
}

async function main(): Promise<void> {
  if (EXE === undefined) {
    console.log("UI_NOT_TESTED: Edge not found");
    process.exit(2);
  }
  const viewer = await startViewer();
  const origin = viewer.origin;
  const profile = mkdtempSync(join(tmpdir(), "d2v1a-profile-"));
  const browser = spawn(EXE, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability", "--no-pings",
    "--disable-client-side-phishing-detection", "--metrics-recording-only", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,msSmartScreenProtection",
    "--proxy-server=http://127.0.0.1:9", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--hide-scrollbars", "about:blank"], { stdio: "ignore", windowsHide: true });
  const shots: { file: string; sha256: string; caseIds: string[]; caption: string }[] = [];
  let ws: WebSocket | null = null;
  try {
    let port = 0;
    for (let i = 0; i < 100 && port === 0; i++) {
      await sleep(100);
      const f = join(profile, "DevToolsActivePort");
      try {
        if (existsSync(f)) port = Number(readFileSync(f, "utf8").split(/\r?\n/)[0]) || 0;
      } catch {
        // the browser is still writing the file; retry
      }
    }
    const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as J;
    const page = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as J[]).find((p) => p.type === "page") as J;
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok) => ws?.addEventListener("open", ok, { once: true }));
    const c = new Cdp(ws);
    const A = { on: true, exceptions: [] as string[], errors: [] as string[], requests: [] as string[] };
    const phaseB: string[] = [];
    const docs: J[] = [];
    c.listen("Runtime.exceptionThrown", (p) => (A.on ? A.exceptions : phaseB).push(String(p.exceptionDetails?.text)));
    c.listen("Log.entryAdded", (p) => {
      if (p.entry?.level === "error" && !/favicon/.test(`${p.entry.url} ${p.entry.text}`) && A.on) A.errors.push(String(p.entry.text));
    });
    c.listen("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error" && A.on) A.errors.push("console.error");
    });
    c.listen("Network.requestWillBeSent", (p) => {
      if (A.on) A.requests.push(String(p.request?.url));
    });
    c.listen("Network.responseReceived", (p) => {
      if (p.type === "Document") docs.push({ url: p.response.url, status: p.response.status, headers: p.response.headers });
    });
    let paused: (ev: J) => void = () => undefined;
    c.listen("Fetch.requestPaused", (ev) => paused(ev));
    let loaded: () => void = () => undefined;
    c.listen("Page.loadEventFired", () => loaded());
    for (const d of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "Accessibility.enable"]) await c.send(d);
    await c.send("Network.setCacheDisabled", { cacheDisabled: true });

    const ev = async (expression: string): Promise<any> => {
      const r = await c.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.text} :: ${expression.slice(0, 80)}`);
      return r.result?.value;
    };
    const waitFor = async (expr: string, ms = 8000): Promise<any> => {
      for (let t = 0; t < ms; t += 50) {
        const v = await ev(expr);
        if (v) return v;
        await sleep(50);
      }
      throw new Error(`timeout: ${expr}`);
    };
    const nav = async (url: string): Promise<J> => {
      const done = new Promise<void>((ok) => { loaded = ok; });
      const r = await c.send("Page.navigate", { url });
      if (r.errorText === undefined) await Promise.race([done, sleep(8000)]);
      return r;
    };
    const vp = (width: number, height: number, mobile: boolean) => c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    const click = async (sel: string): Promise<void> => {
      const b = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: "center" });
        const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; })()`);
      if (b === null || b.w === 0) throw new Error(`not clickable ${sel}`);
      for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: b.x, y: b.y, button: "left", clickCount: 1 });
    };
    const KEYS: J = { Tab: 9, Enter: 13, " ": 32, ArrowDown: 40 };
    const key = async (k: string) => {
      const code = k === " " ? "Space" : k;
      await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k], ...(k === "Enter" ? { text: "\r" } : k === " " ? { text: " " } : {}) });
      await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] });
    };
    const unsettle = () => ev(`document.body.removeAttribute("data-settled")`);
    const settled = () => waitFor(`document.body.getAttribute("data-settled")`);
    const go = (s: string) => click(`#nav-${s}`);
    const act = async (action: string) => {
      await go("change");
      await unsettle();
      await click(`[data-focus-key="act-${action}"]`);
      return settled();
    };
    const review = async () => {
      await go("editorial");
      await unsettle();
      await click(`[data-focus-key="review"]`);
      return settled();
    };
    const choose = async (q: string, refIdx: number, choiceIdx: number) => {
      await go("visitor");
      await click(`#${q}-evidence-${refIdx}`);
      await click(`#${q}-choice-${choiceIdx}`);
      await unsettle();
      await click(`[data-focus-key="submit-${q}"]`);
      return settled();
    };
    const qBlocks = () => ev(`document.querySelectorAll("#visitor-questions [data-q-block]").length`);
    const b5Blocks = () => ev(`document.querySelectorAll("#visitor-preview [data-b5-block]").length`);
    const statusText = () => ev(`document.getElementById("status").textContent`);
    const statusState = () => ev(`document.getElementById("status").getAttribute("data-state")`);
    const bodyText = () => ev(`document.body.textContent`);
    const media = () => ev(`document.querySelectorAll("img,video,audio,iframe,object,embed,source,picture,script:not([src])").length`);
    const shot = async (file: string, caseIds: string[], caption: string, full = true) => {
      const r = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: full });
      const buf = Buffer.from(r.data as string, "base64");
      writeFileSync(join(OUT, file), buf);
      shots.push({ file, sha256: sha(buf), caseIds, caption });
    };
    const announced: J = {};
    const note = async (st: string) => {
      announced[st] = await statusText();
    };

    // ---------- Phase A: the full demo path by mouse at desktop width ----------
    await vp(1280, 800, false);
    await nav(`${origin}/demo`);
    await settled();
    await act("RESET");
    const q01 = { questions: await qBlocks(), b5: await b5Blocks(), state: await statusState() };
    record("Q01", q01, q01.questions === B("Q01").visitorQuestionBlocks && q01.b5 === 11 && q01.state === "PENDING" ? [] : [`pending ${JSON.stringify(q01)}`]);
    await go("intake");
    await shot("V1A_01_intake_1280.png", ["Q01"], "1. 자료 확인 — 가상 기록 두 건, 권리와 해시");
    await go("editorial");
    await shot("V1A_02_editorial_pending_1280.png", ["Q01"], "2. 데모 편집 검토 — 검토 전 (질문 0개 공개)");
    await go("visitor");
    await shot("V1A_03_visitor_pending_1280.png", ["Q01"], "3. 방문자 탐험 — 검토 전: 인용 11블록, 질문 0개");

    await review();
    await note("CURRENT");
    const banner = await ev(`(() => { const t = [...document.querySelectorAll("#editorial-body .banner")].find((n) => n.textContent === ${JSON.stringify(CASES.contract.systemCopy.editorialBanner)}); return !!t && t.offsetParent !== null; })()`);
    const q02 = { questions: await qBlocks(), banner, state: await statusState() };
    record("Q02", q02, q02.questions === 2 && banner === true && q02.state === "CURRENT" ? [] : [`reviewed ${JSON.stringify(q02)}`]);
    await shot("V1A_04_editorial_reviewed_1280.png", ["Q02"], "2. 데모 편집 검토 — DEMO_MARK_REVIEWED 후 영수증 2개");
    await go("visitor");
    await shot("V1A_05_visitor_questions_1280.png", ["Q02"], "3. 방문자 탐험 — 데모 검토된 질문 Q1·Q2");

    await choose("Q1", 0, 1);
    const ackVisible = await ev(`[...document.querySelectorAll("#visitor-questions .ack")].some((n) => n.textContent === ${JSON.stringify(CASES.contract.systemCopy.ack)} && n.offsetParent !== null)`);
    const traceItems = await ev(`document.querySelectorAll("#visitor-trace .ribbon li").length`);
    record("E03", { ackVisible, traceItems }, ackVisible && traceItems >= 8 ? [] : [`ack ${ackVisible} trace ${traceItems}`]);
    await choose("Q2", 0, 0);
    const completion = await ev(`[...document.querySelectorAll("#visitor-questions .completion")].some((n) => n.textContent === ${JSON.stringify(CASES.contract.systemCopy.completion)})`);
    const text1: string = await bodyText();
    const forbidden = (B("E05").forbiddenDomText as string[]).filter((w) => text1.includes(w));
    record("E05", { completion, forbiddenFound: forbidden }, completion && forbidden.length === 0 ? [] : ["completion or forbidden text"]);
    await shot("V1A_06_visitor_chosen_1280.png", ["E03", "E05"], "3. 방문자 탐험 — 근거·선택 기록, 추적 리본, 완료 표시");

    await act("REVOKE_RIGHTS");
    await note("BLOCKED");
    const t2: string = await bodyText();
    const leaked = (B("R01").noLedgerTextInDom as string[]).filter((w) => t2.includes(w));
    const r01 = { questions: await qBlocks(), b5: await b5Blocks(), state: await statusState(), leaked, media: await media() };
    record("R01", r01, r01.questions === 0 && r01.b5 === 0 && r01.state === "BLOCKED" && leaked.length === 0 && r01.media === 0 ? [] : [`revoke ${JSON.stringify(r01)}`]);
    await go("visitor");
    await shot("V1A_07_visitor_revoked_1280.png", ["R01"], "3. 방문자 탐험 — 권리 회수: 인용과 질문 모두 제거 (BLOCKED)");
    await act("RESTORE_RIGHTS");
    const afterRestore = await qBlocks();
    await note("STALE_RESTORE");
    await review();
    const afterReReview = await qBlocks();
    record("R02", { afterRestore, afterReReview }, afterRestore === B("R02").afterRestoreQuestionBlocks && afterReReview === B("R02").afterReReviewQuestionBlocks ? [] : ["restore/re-review"]);

    await go("visitor");
    await click("#Q2-evidence-0");
    await click("#Q2-choice-0");
    await unsettle();
    await click(`[data-focus-key="submit-Q2"]`);
    await settled();
    await act("SET_LEDGER_IN_SERVICE");
    await note("STALE");
    const e06 = { questions: await qBlocks(), b5: await b5Blocks(), state: await statusState() };
    record("E06", e06, e06.questions === 0 && e06.b5 === 0 && e06.state === "STALE" ? [] : [`change ${JSON.stringify(e06)}`]);
    await shot("V1A_08_change_in_service_1280.png", ["E06"], "4. 자료 변경 — ARC-02 serviceStatus → IN_SERVICE: 영수증 무효 (STALE)");
    await go("visitor");
    await shot("V1A_09_visitor_stale_1280.png", ["E06"], "3. 방문자 탐험 — 변경 직후: 인용 0, 질문 0");
    await review();
    const optText: string = await ev(`document.getElementById("visitor-questions").textContent`);
    record("R03", { optionHasInService: optText.includes(B("R03").afterReReviewOptionIncludes), questions: await qBlocks() },
      optText.includes(B("R03").afterReReviewOptionIncludes) && (await qBlocks()) === 2 ? [] : ["re-review did not bind IN_SERVICE"]);
    await go("visitor");
    await shot("V1A_10_visitor_rereviewed_in_service_1280.png", ["R03"], "3. 방문자 탐험 — 새 데모 검토 후 Q2 선택지가 IN_SERVICE에 묶임");

    // U01: keyboard-only two-question flow from a reset.
    {
      const e = B("U01");
      const p: string[] = [];
      await nav(`${origin}/demo`);
      await settled();
      let keys = 0;
      const outlines: J = {};
      const who = `(() => { const a = document.activeElement; if (!a) return ""; return a.getAttribute("data-focus-key") || a.id || a.tagName; })()`;
      const tabTo = async (target: string) => {
        for (let i = 0; i < 40; i++) {
          await key("Tab");
          keys++;
          const w: string = await ev(who);
          outlines[w] = await ev(`(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth); })()`);
          if (w === target) return;
        }
        throw new Error(`keyboard could not reach ${target}`);
      };
      const press = async (k: string, wait = true) => {
        if (wait) await unsettle();
        await key(k);
        keys++;
        if (wait) await settled();
      };
      await tabTo("nav-change");
      await press("Enter", false);
      await tabTo("act-RESET");
      await press("Enter");
      await tabTo("nav-editorial");
      await press("Enter", false);
      await tabTo("review");
      await press("Enter");
      await tabTo("nav-visitor");
      await press("Enter", false);
      for (const q of ["Q1", "Q2"]) {
        await tabTo(`${q}-evidence-0`);
        await press(" ", false);
        await tabTo(`${q}-choice-0`);
        await press(" ", false);
        await tabTo(`submit-${q}`);
        await press("Enter");
      }
      const done = await ev(`[...document.querySelectorAll("#visitor-questions .completion")].some((n) => n.textContent === ${JSON.stringify(e.expectCompletion)})`);
      const recorded = await ev(`document.querySelectorAll("#visitor-questions .ok-line").length`);
      if (!done) p.push("no completion");
      if (recorded !== e.expectChoices) p.push(`recorded ${recorded}`);
      if (keys > e.maxKeys) p.push(`keys ${keys}`);
      for (const [k, w] of Object.entries(outlines)) if (/^(nav-|review|submit-|act-|Q[12]-)/.test(k) && (w as number) < e.minOutlineWidthPx) p.push(`weak focus ${k}`);
      await shot("V1A_11_keyboard_completed_1280.png", ["U01"], "키보드만으로 두 질문 탐험 완료 (U01)", false);
      record("U01", { keys, recorded, completion: done, outlineWidths: outlines }, p);
    }

    // U03: live region semantics and focus after a keyboard-triggered review -> blocked transition.
    {
      const e = B("U03");
      const p: string[] = [];
      const sem = await ev(`(() => { const s = document.getElementById("status"); return { role: s.getAttribute("role"), live: s.getAttribute("aria-live"), atomic: s.getAttribute("aria-atomic"),
        lang: document.documentElement.lang, h1: document.querySelectorAll("h1").length,
        unnamed: [...document.querySelectorAll("button, input")].filter((b) => b.tagName === "INPUT" ? !document.querySelector('label[for="' + b.id + '"]') : !(b.textContent || "").trim()).length }; })()`);
      if (sem.role !== e.liveRole || sem.live !== e.ariaLive || sem.lang !== "ko" || sem.h1 !== 1 || sem.unnamed !== 0) p.push(`semantics ${JSON.stringify(sem)}`);
      for (const [st, word] of Object.entries(e.announces as J)) if (!String(announced[st] ?? "").includes(word as string)) p.push(`announce ${st}`);
      await go("change");
      await ev(`document.querySelector('[data-focus-key="act-REVOKE_RIGHTS"]').focus()`);
      await unsettle();
      await key("Enter");
      await settled();
      const focus = await ev(`(() => { const a = document.activeElement; return { onBody: a === document.body || a === null, visible: !!a && a.offsetParent !== null, key: a ? (a.getAttribute("data-focus-key") || a.id) : null }; })()`);
      if (e.focusNotLostOnBody && (focus.onBody || !focus.visible)) p.push(`focus lost ${JSON.stringify(focus)}`);
      const ax = await c.send("Accessibility.getFullAXTree");
      const statusNodes = (ax.nodes as J[]).filter((x) => x.role?.value === "status").length;
      if (statusNodes < 1) p.push("no status role");
      record("U03", { semantics: sem, announced, focusAfterBlock: focus, axStatusNodes: statusNodes }, p);
    }

    // U02: narrow viewports in four states, every screen.
    {
      const e = B("U02");
      const p: string[] = [];
      const widths: J = {};
      for (const w of e.widths as number[]) {
        await vp(w, w === 320 ? 800 : 844, true);
        await nav(`${origin}/demo`);
        await settled();
        const measure = async (state: string) => {
          for (const s of ["intake", "editorial", "visitor", "change"]) {
            await go(s);
            const sw = await ev(`Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)`);
            widths[`${w}/${state}/${s}`] = sw;
            if (sw > w) p.push(`overflow ${w}/${state}/${s} ${sw}`);
          }
        };
        await act("RESET");
        await measure("PENDING");
        await review();
        await measure("REVIEWED");
        await go("visitor");
        await shot(`V1A_12_visitor_reviewed_${w}.png`, ["U02"], `${w}px — 데모 검토된 질문`);
        await choose("Q1", 0, 2);
        await choose("Q2", 0, 2);
        await measure("CHOSEN");
        await act("REVOKE_RIGHTS");
        await measure("BLOCKED");
        await go("visitor");
        await shot(`V1A_13_visitor_blocked_${w}.png`, ["U02"], `${w}px — 권리 회수 후 차단`);
      }
      await vp(1280, 800, false);
      record("U02", { scrollWidths: widths }, p);
    }

    // U06 for phase A.
    A.on = false;
    {
      const foreign = A.requests.filter((u) => !u.startsWith(`${origin}/`) && u !== "about:blank");
      const p: string[] = [];
      if (A.exceptions.length) p.push(`exceptions ${A.exceptions.length}`);
      if (A.errors.length) p.push(`console errors ${A.errors.join(" | ")}`);
      if (foreign.length) p.push(`foreign ${foreign.join(",")}`);
      if ((await media()) !== 0) p.push("media");
      record("U06", { exceptions: A.exceptions, consoleErrors: A.errors, distinctRequests: [...new Set(A.requests.map((u) => u.replace(origin, "<origin>")))] }, p);
    }

    // ---------- Phase B: interception, tampering, ordering, host checks ----------
    await nav(`${origin}/demo`);
    await settled();
    await act("RESET");
    await review();
    const redigest = (v: J) => {
      const { responseDigest: _d, ...b } = v;
      return { ...v, responseDigest: createHash("sha256").update(canonicalJson(b), "utf8").digest("hex") };
    };
    const tamper = async (f: (v: J) => J) => {
      await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/demo", requestStage: "Response" }] });
      paused = async (e2: J) => {
        const b = await c.send("Fetch.getResponseBody", { requestId: e2.requestId });
        const v = JSON.parse(b.base64Encoded ? Buffer.from(b.body, "base64").toString("utf8") : b.body);
        await c.send("Fetch.fulfillRequest", { requestId: e2.requestId, responseCode: 200, responseHeaders: e2.responseHeaders, body: Buffer.from(JSON.stringify(f(v))).toString("base64") });
      };
      try {
        const st = await act("NO_OP_REWRITE");
        return { state: st, questions: await qBlocks(), b5: await b5Blocks(), created: await ev(`document.querySelectorAll("img,iframe,script:not([src])").length`), pwned: await ev(`window.__v1apwned`) };
      } finally {
        await c.send("Fetch.disable");
        paused = () => undefined;
      }
    };
    const T: Record<string, (v: J) => J> = {
      HTML_IN_QUESTION: (v) => { v.questions[0].trustedEditorialText = "<img src=x onerror=\"window.__v1apwned=1\">"; return redigest(v); },
      BIDI_IN_OPTION: (v) => { v.questions[1].options[0].text = "원문 기록\u202e NOT_RECORDED"; return redigest(v); },
      URL_IN_LABEL: (v) => { v.questions[0].sourceRefs[0].label = "https://example.invalid/arc-01.png"; return redigest(v); },
      UNKNOWN_CHOICE_ID: (v) => { v.questions[0].options[0].choiceId = "Q1-Z"; return redigest(v); },
      UNKNOWN_VIEW_KIND: (v) => { v.questions[0].kind = "MODEL_QUESTION"; return redigest(v); },
      EXTRA_VIEW_FIELD: (v) => { v.questions[0].feedback = "정답입니다"; return redigest(v); },
    };
    for (const [name, f] of Object.entries(T)) {
      const o = await tamper(f);
      const id = name.startsWith("UNKNOWN_VIEW") || name.startsWith("EXTRA_VIEW") ? "Q06" : "U04";
      record(id, { [name]: o }, o.state === "CLIENT_REJECTED" && o.questions === 0 && o.b5 === 0 && o.created === 0 && o.pwned === undefined ? [] : [`${name} ${JSON.stringify(o)}`]);
    }

    // R05: hold the change request; while pending nothing old may remain.
    await act("NO_OP_REWRITE");
    const held: J[] = [];
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/demo", requestStage: "Request" }] });
    paused = (e2: J) => {
      held.push(e2);
    };
    await go("change");
    await unsettle();
    await click(`[data-focus-key="act-SET_LEDGER_IN_SERVICE"]`);
    for (let i = 0; i < 100 && held.length === 0; i++) await sleep(20);
    const pending = { questions: await qBlocks(), b5: await b5Blocks(), state: await statusState() };
    record("R05", pending, pending.questions === 0 && pending.b5 === 0 && pending.state === "LOADING" ? [] : [`pending ${JSON.stringify(pending)}`]);
    await c.send("Fetch.continueRequest", { requestId: held.shift()?.requestId });
    await settled();
    // R06 (browser ordering): a visitor choice is held, rights are revoked meanwhile, then the late choice is released.
    paused = () => undefined;
    await c.send("Fetch.disable");
    await review();
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/demo", requestStage: "Request" }] });
    paused = (e2: J) => {
      held.push(e2);
    };
    await go("visitor");
    await click("#Q1-evidence-0");
    await click("#Q1-choice-0");
    await click(`[data-focus-key="submit-Q1"]`);
    for (let i = 0; i < 100 && held.length === 0; i++) await sleep(20);
    const late = held.shift();
    await go("change");
    await unsettle();
    await click(`[data-focus-key="act-REVOKE_RIGHTS"]`);
    for (let i = 0; i < 100 && held.length === 0; i++) await sleep(20);
    await c.send("Fetch.continueRequest", { requestId: held.shift()?.requestId });
    await settled();
    try {
      await c.send("Fetch.continueRequest", { requestId: late?.requestId });
    } catch {
      // already aborted by the page
    }
    await sleep(700);
    paused = () => undefined;
    await c.send("Fetch.disable");
    const r06 = { questions: await qBlocks(), b5: await b5Blocks(), state: await statusState() };
    record("R06", { ...r06, ordering: "VISITOR_SELECT_EVIDENCE held, REVOKE_RIGHTS released first, late choice released after" },
      r06.questions === 0 && r06.b5 === 0 && r06.state === "BLOCKED" ? [] : [`late ${JSON.stringify(r06)}`]);

    // U06 storage, U05 CSP and foreign host.
    const st = await ev(`(async () => ({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie,
      workers: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0, caches: (await caches.keys()).length }))()`);
    record("U06", { storage: st, phaseB_exceptions: phaseB }, st.local === 0 && st.session === 0 && st.cookie === "" && st.workers === 0 && st.caches === 0 && phaseB.length === 0 ? [] : ["storage or exception"]);
    const demoDoc = docs.find((d) => d.url === `${origin}/demo`);
    const csp = demoDoc?.headers["content-security-policy"] ?? demoDoc?.headers["Content-Security-Policy"];
    const foreignNav = await nav(`http://localhost:${viewer.port}/demo`);
    const shown = foreignNav.errorText === undefined ? await ev(`document.getElementById("status") !== null`) : false;
    record("U05", { servedCspMatchesD2V0: csp === CSP, localhost: { navigationError: foreignNav.errorText ?? null, appShown: shown } }, csp === CSP && !shown ? [] : ["csp or foreign host"]);

    // ---------- Korean visual QA PDF from the real screenshots (local file, printed by the same browser) ----------
    const ids = CASES.cases.map((x) => x.id);
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const rows = ids.filter((i) => results[i] !== undefined).map((i) => `<tr><td>${i}</td><td>${esc(CASES.cases.find((x) => x.id === i)?.title ?? "")}</td><td>${results[i].pass ? "PASS" : "FAIL"}</td></tr>`).join("");
    const pdfShots = shots.filter((s) => /_(01|04|05|06|07|08|10|11)_|_12_visitor_reviewed_320|_13_visitor_blocked_320|_12_visitor_reviewed_390|_13_visitor_blocked_390/.test(s.file));
    const figs = pdfShots.map((s) => `<figure><img src="${esc(s.file)}"><figcaption>${esc(s.caption)} · SHA-256 ${s.sha256.slice(0, 16)}…</figcaption></figure>`).join("");
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>D2-V1A 시각 QA</title><style>
      body{font-family:"Malgun Gothic",sans-serif;margin:0;color:#222} h1{font-size:20px} h2{font-size:15px;margin-top:14px} p,td,th,li{font-size:11px;line-height:1.5}
      table{border-collapse:collapse;width:100%} td,th{border:1px solid #bbb;padding:3px 5px;text-align:left} .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
      figure{margin:0;break-inside:avoid} img{width:100%;max-height:118mm;object-fit:contain;object-position:top;border:1px solid #ccc} figcaption{font-size:9px;color:#444}
      .pb{break-before:page}</style></head><body>
      <h1>Re:Collection D2-V1A 시각 QA 보고서 (로컬, 게시 안 됨)</h1>
      <p>브라우저: ${esc(String(version.Browser))} headless · CDP · Node 24 내장 기능만 사용 · 격리: 일회용 프로필, 루프백 외 차단 프록시, 127.0.0.1만 해석.</p>
      <p>범위: 가상 기록 ARC-01·ARC-02, 데모 편집 검토(DEMO_EDITORIAL_REVIEW, 실제 큐레이터 승인 아님), publishable=false, historicalTruthVerified=false. 개발용 케이스이며 독립 평가가 아닙니다.</p>
      <h2>브라우저 계층 결과 (${Object.values(results).filter((r) => r.pass).length}/${Object.keys(results).length})</h2><table><tr><th>케이스</th><th>내용</th><th>결과</th></tr>${rows}</table>
      <h2 class="pb">실제 캡처 화면</h2><div class="grid">${figs}</div></body></html>`;
    writeFileSync(join(OUT, "D2_V1A_VISUAL_QA.html"), html, "utf8");
    await vp(794, 1123, false);
    await nav(pathToFileURL(join(OUT, "D2_V1A_VISUAL_QA.html")).href);
    await sleep(500);
    const pdf = await c.send("Page.printToPDF", { printBackground: true, paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.4, marginBottom: 0.4, marginLeft: 0.4, marginRight: 0.4 });
    const pdfBuf = Buffer.from(pdf.data as string, "base64");
    writeFileSync(join(OUT, "D2_V1A_VISUAL_QA_REPORT.pdf"), pdfBuf);
    const pages = (pdfBuf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

    const scrub = (s: string) => s.replaceAll(origin, "<origin>").replaceAll(`127.0.0.1:${viewer.port}`, "127.0.0.1:<port>").replaceAll(`localhost:${viewer.port}`, "localhost:<port>");
    const evidence = {
      evidenceVersion: "d2-v1a-browser-1", tool: "tools/local-viewer/demo-qa.ts (CDP over Node 24 built-ins; no npm package)",
      browser: { executable: "msedge.exe", product: version.Browser, protocol: version["Protocol-Version"], headless: true },
      note: "Browser layer of the frozen D2-V1A cases. Ports and timings omitted. Screenshots and the PDF stay outside the repository; their SHA-256 values are listed.",
      results: Object.fromEntries(ids.filter((i) => results[i] !== undefined).map((i) => [i, results[i]])),
      casesWithoutBrowserLayer: ids.filter((i) => results[i] === undefined),
      screenshots: shots, pdf: { file: "D2_V1A_VISUAL_QA_REPORT.pdf", sha256: sha(pdfBuf), bytes: pdfBuf.length, pages },
    };
    writeFileSync(join(REPO_ROOT, "reports/evidence/D2_V1A_BROWSER_QA.json"), JSON.stringify(evidence, (_k, v) => (typeof v === "string" ? scrub(v) : v), 2) + "\n", "utf8");
    console.log(`browser ${version.Browser}; browser-layer cases ${Object.keys(results).length}, passed ${Object.values(results).filter((r) => r.pass).length}; screenshots ${shots.length}; pdf pages ${pages}`);
    for (const [k, r] of Object.entries(results)) console.log(`${k} ${r.pass ? "PASS" : "FAIL"} ${r.problems.join(" | ")}`);
  } finally {
    ws?.close();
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
}
await main();
