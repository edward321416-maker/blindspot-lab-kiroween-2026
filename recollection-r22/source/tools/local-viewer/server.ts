// D2-V0 loopback-only viewer server (ADR-0008). Node 24 node:http, bound to 127.0.0.1 on an ephemeral port.
// Reads its trusted inputs once at startup (hash-checked against the frozen D2-V0 manifest), never writes files,
// never fetches, never proxies. Routes: GET /, GET /demo, GET /assets/<exact file>, GET /healthz,
// POST /api/preview, POST /api/demo (D2-V1A, ADR-0009), GET /api/events (B09 server event stream, ADR-0011).
// One rights authority for every route (ADR-0010). D2-V1B (ADR-0012): /demo serves every case of the hash-locked case
// catalog through the same chain, review gate and renderer; SELECT_CASE switches the active case.
// Run: node tools/local-viewer/server.ts   (Ctrl+C to stop)
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonText } from "../../src/contract/spec.ts";
import { activeState, caseProblems, initialSession, loadDemoTrusted, sessionAction, sessionHeld, sessionView } from "../../src/demo-editorial/demo.ts";
import type { DemoBase, DemoCase, DemoCatalog, DemoTrusted } from "../../src/demo-editorial/demo.ts";
import { CASE_CATALOG_VERSION } from "../../src/demo-editorial/contract.ts";
import type { DemoCaseDef } from "../../src/demo-editorial/contract.ts";
import { API_VERSION, buildPreviewResponse, MAX_BODY_BYTES, parsePreviewRequest } from "../../src/local-viewer/api.ts";
import { catalogProblems, runScenario } from "../../src/local-viewer/scenarios.ts";
import type { Catalog, Trusted } from "../../src/local-viewer/scenarios.ts";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const MANIFEST = "reports/evidence/D2_V0_CASES_FROZEN_MANIFEST.json";
/** D2-V1B (ADR-0012): the demo case catalog and every case fixture are read only if they match this manifest. */
export const CASES_MANIFEST = "reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json";
export const CASES_CATALOG = "viewer/demo-cases.json";
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; font-src 'none'; "
  + "media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const CSRF_HEADER = "x-recollection-csrf";
/**
 * B09 (ADR-0011): the server event stream. GET /api/events, optionally with ?tab=<32 lowercase hex> chosen by a /demo tab;
 * the same id in X-ReCollection-Tab on that tab's POST /api/demo keeps its own change from being echoed back to it.
 */
const EVENTS_ROUTE = /^\/api\/events(?:\?tab=([0-9a-f]{32}))?$/;
const TAB_ID = /^[0-9a-f]{32}$/;
const TAB_HEADER = "x-recollection-tab";
const MAX_STREAMS = 16;
const RETRY_MS = 1000;
const STREAM_KIND = "recollection-demo-state";
const ASSETS: Readonly<Record<string, { file: string; type: string }>> = {
  "/assets/app.js": { file: "viewer/app.js", type: "text/javascript; charset=utf-8" },
  "/assets/render.js": { file: "viewer/render.js", type: "text/javascript; charset=utf-8" },
  "/assets/style.css": { file: "viewer/style.css", type: "text/css; charset=utf-8" },
  "/assets/demo-app.js": { file: "viewer/demo-app.js", type: "text/javascript; charset=utf-8" },
  "/assets/demo-render.js": { file: "viewer/demo-render.js", type: "text/javascript; charset=utf-8" },
  "/assets/demo.css": { file: "viewer/demo.css", type: "text/css; charset=utf-8" },
  "/assets/live.js": { file: "viewer/live.js", type: "text/javascript; charset=utf-8" },
};
const COMMON_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CSP,
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};
/**
 * F1 (ADR-0010): what GET / serves while the /demo state holds a revocation (rights revoked, or restored but not yet
 * re-reviewed). No script, no token, no scenario control and no source text; it links back to /demo.
 */
const HELD_PAGE = Buffer.from(`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Re:Collection D2-V0 권리 보류 (게시 안 됨)</title>
<link rel="stylesheet" href="/assets/style.css">
</head>
<body>
<header class="top">
  <h1>Re:Collection 로컬 미리보기 <span class="tag">D2-V0</span></h1>
  <p class="flags"><span class="flag">DEMO_SIMULATION</span> <span class="flag">DEMO_ONLY</span> <span class="flag">게시 안 됨 · publishable: false</span></p>
</header>
<div class="statusbar">
  <p id="status" role="status" data-state="RIGHTS_WITHHELD">권리 보류: 데모(/demo)의 한 사례에서 기록 권리가 회수되었거나, 복원 뒤 새 데모 검토를 기다리고 있습니다. 이 서버의 모든 화면이 같은 권리 상태를 따르므로 미리보기를 보여 주지 않습니다.</p>
</div>
<div class="layout">
<main id="main">
  <section aria-label="권리 보류 안내">
    <p class="small">DEMO_ONLY: 권리 회수·복원은 권리 보유자 행동을 흉내 내는 데모 조작이며 실제 권리 결정이 아닙니다.</p>
    <p class="small"><a href="/demo">데모(/demo)로 돌아가기</a></p>
  </section>
</main>
</div>
</body>
</html>
`, "utf8");

export interface Viewer { server: Server; port: number; origin: string; close(): Promise<void> }

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** Read and hash-check every trusted input listed in the frozen manifest. Throws on any mismatch (fail closed). */
export function loadTrusted(root: string = REPO_ROOT): DemoBase {
  const manifest = JSON.parse(readFileSync(join(root, MANIFEST), "utf8")) as { files: Record<string, string> };
  const read = (rel: string): string => {
    const expected = manifest.files[rel];
    const bytes = readFileSync(join(root, rel));
    if (expected === undefined || sha256(bytes) !== expected) throw new Error(`trusted input does not match the frozen manifest: ${rel}`);
    return bytes.toString("utf8");
  };
  const catalog = JSON.parse(read("viewer/scenarios.json")) as Catalog & { fixtures: { snapshot: string; register: string; specs: Record<string, string> } };
  const problems = catalogProblems(catalog);
  if (problems.length > 0) throw new Error(`scenario catalog rejected: ${problems.join(",")}`);
  const specTexts: Record<string, string> = {};
  for (const [name, rel] of Object.entries(catalog.fixtures.specs)) specTexts[name] = read(rel);
  const trusted: DemoBase = { catalog, specTexts, snapshot: JSON.parse(read(catalog.fixtures.snapshot)), register: JSON.parse(read(catalog.fixtures.register)) };
  // D2-V1B (ADR-0012): the default demo case is attached when it is built on these same D2-V0 fixtures.
  const { defs, defaultCaseId, readCase } = readCaseCatalog(root);
  const def = defs.find((d) => d.caseId === defaultCaseId) as DemoCaseDef;
  if (def.fixtures.snapshot === catalog.fixtures.snapshot && def.fixtures.register === catalog.fixtures.register) trusted.demoCase = resolveCase(def, readCase);
  return trusted;
}

/** A reader that returns a file only if its exact relative path is listed in `manifestRel` with the same SHA-256. */
function manifestReader(root: string, manifestRel: string): (rel: string) => string {
  const manifest = JSON.parse(readFileSync(join(root, manifestRel), "utf8")) as { files: Record<string, string> };
  return (rel: string): string => {
    const expected = typeof rel === "string" && Object.hasOwn(manifest.files, rel) ? manifest.files[rel] : undefined;
    if (expected === undefined) throw new Error(`trusted input does not match the frozen manifest: ${String(rel)}`);
    const bytes = readFileSync(join(root, rel));
    if (sha256(bytes) !== expected) throw new Error(`trusted input does not match the frozen manifest: ${rel}`);
    return bytes.toString("utf8");
  };
}
/** D2-V1B: the hash-locked case catalog, checked closed at its top level (each case is checked by caseProblems). */
function readCaseCatalog(root: string): { defs: DemoCaseDef[]; defaultCaseId: string; readCase: (rel: string) => string } {
  const readCase = manifestReader(root, CASES_MANIFEST);
  const cat = JSON.parse(readCase(CASES_CATALOG)) as Record<string, unknown>;
  const keys = Object.keys(cat).sort().join(",");
  if (keys !== "cases,catalogVersion,defaultCaseId,note" || cat.catalogVersion !== CASE_CATALOG_VERSION || !Array.isArray(cat.cases) || cat.cases.length < 1 || cat.cases.length > 8) {
    throw new Error("demo case catalog rejected: shape");
  }
  const defs = cat.cases as DemoCaseDef[];
  const ids = defs.map((d) => (typeof d === "object" && d !== null ? d.caseId : null));
  if (new Set(ids).size !== ids.length || !ids.includes(cat.defaultCaseId as string)) throw new Error("demo case catalog rejected: case ids");
  for (const d of defs) {
    if (typeof d.fixtures !== "object" || d.fixtures === null) throw new Error("demo case catalog rejected: fixtures");
  }
  return { defs, defaultCaseId: cat.defaultCaseId as string, readCase };
}
const resolveCase = (def: DemoCaseDef, read: (rel: string) => string): DemoCase =>
  ({ ...def, previewSpecText: read(def.fixtures.previewSpec), draftSpecText: read(def.fixtures.draftSpec) });

/**
 * D2-V1B (ADR-0012): every demo case of the catalog, each on its own hash-checked snapshot, register, specs and editorial
 * template, through the same loader. A case that fails its closed check stops the server from starting (fail closed).
 */
export function loadDemoCases(root: string = REPO_ROOT, base: Trusted = loadTrusted(root)): DemoCatalog {
  const { defs, defaultCaseId, readCase } = readCaseCatalog(root);
  const cases: Record<string, DemoTrusted> = {};
  for (const def of defs) {
    const demoCase = resolveCase(def, readCase);
    const caseBase: DemoBase = { catalog: base.catalog, specTexts: {}, snapshot: JSON.parse(readCase(def.fixtures.snapshot)),
      register: JSON.parse(readCase(def.fixtures.register)), demoCase };
    const t = loadDemoTrusted(caseBase, JSON.parse(readCase(def.fixtures.editorial)));
    const problems = caseProblems(t);
    if (problems.length > 0) throw new Error(`demo case rejected: ${String(def.caseId)}: ${problems.join(",")}`);
    cases[def.caseId] = t;
  }
  return { defaultCaseId, order: defs.map((d) => d.caseId), cases };
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}): void {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  res.writeHead(status, { ...COMMON_HEADERS, "Content-Type": type, "Content-Length": String(buf.length), ...extra });
  res.end(buf);
}
const sendError = (res: ServerResponse, status: number, error: string, extra: Record<string, string> = {}): void =>
  send(res, status, "application/json; charset=utf-8", JSON.stringify({ apiVersion: API_VERSION, error }), extra);

const isLoopback = (a: string | undefined): boolean => a === "127.0.0.1" || a === "::ffff:127.0.0.1";

/** Start the viewer on 127.0.0.1 and an ephemeral port. `root` lets tests point at a copied tree. */
export async function startViewer(options: { root?: string } = {}): Promise<Viewer> {
  const root = options.root ?? REPO_ROOT;
  const trusted = loadTrusted(root);
  const assets = new Map<string, { body: Buffer; type: string }>();
  for (const [path, a] of Object.entries(ASSETS)) assets.set(path, { body: readFileSync(join(root, a.file)), type: a.type });
  const token = randomBytes(32).toString("hex");
  const shell = readFileSync(join(root, "viewer/index.html"), "utf8");
  if (!shell.includes("__D2_CSRF__")) throw new Error("index.html lacks the CSRF placeholder");
  const html = Buffer.from(shell.replace("__D2_CSRF__", token), "utf8");
  const demoShell = readFileSync(join(root, "viewer/demo.html"), "utf8");
  if (!demoShell.includes("__D2_CSRF__")) throw new Error("demo.html lacks the CSRF placeholder");
  const demoHtml = Buffer.from(demoShell.replace("__D2_CSRF__", token), "utf8");
  const demoCases = loadDemoCases(root, trusted);
  // Demo state: in memory only, one per case and server process, gone when it stops (D2-V1A, ADR-0009; D2-V1B, ADR-0012).
  let session = initialSession(demoCases);
  // F1 (ADR-0010): one rights authority for every output path of this server. A revocation recorded by /demo in any case,
  // and a restoration that has not been re-reviewed yet, withholds the D2-V0 page and preview API as well.
  const rightsHeld = (): boolean => sessionHeld(session);
  // B09 (ADR-0011): server-sent invalidation. Every open event stream gets the current demo state version when it opens
  // and again after each change, except the stream of the tab that made the change (it gets its own answer). A message
  // carries no content, no token and no decision: every page asks again through the CSRF-checked API before it shows
  // anything, and the rights hold above still applies to every route.
  const streams = new Map<ServerResponse, string | null>();
  const versionMessage = (): string => `data: ${JSON.stringify({ kind: STREAM_KIND, stateVersion: activeState(session).stateVersion })}\n\n`;
  const notify = (except: string | null): void => {
    const message = versionMessage();
    for (const [stream, tab] of streams) {
      if (except !== null && tab === except) continue;
      try {
        stream.write(message);
      } catch {
        streams.delete(stream);
      }
    }
  };
  const openStream = (req: IncomingMessage, res: ServerResponse, tab: string | null): void => {
    if (streams.size >= MAX_STREAMS) return sendError(res, 503, "TOO_MANY_STREAMS");
    res.writeHead(200, { ...COMMON_HEADERS, "Content-Type": "text/event-stream; charset=utf-8" });
    res.write(`retry: ${RETRY_MS}\n${versionMessage()}`);
    streams.set(res, tab);
    const drop = (): void => {
      streams.delete(res);
    };
    req.on("close", drop);
    res.on("close", drop);
    res.on("error", drop);
  };
  const tabOf = (req: IncomingMessage): string | null => {
    const h = req.headers[TAB_HEADER];
    return typeof h === "string" && TAB_ID.test(h) ? h : null;
  };
  const handleDemo = (res: ServerResponse, text: string, tab: string | null): void => {
    const parsed = parseJsonText(text);
    if (parsed.issues.length > 0) return sendError(res, 400, "INVALID_JSON");
    const r = sessionAction(demoCases, session, parsed.value);
    if (r.status !== 200) return sendError(res, r.status, r.error ?? "REJECTED");
    const changed = activeState(r.session).stateVersion !== activeState(session).stateVersion;
    session = r.session;
    // B09: every other open page hears of the change first; the acting tab learns it from this answer.
    if (changed) notify(tab);
    send(res, 200, "application/json; charset=utf-8", JSON.stringify(sessionView(demoCases, session, r.ack)));
  };
  const baseline = runScenario(trusted, "BASELINE_QUOTE");
  let port = 0;

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (!isLoopback(req.socket.remoteAddress)) return sendError(res, 403, "NOT_LOOPBACK");
    // Exact Host: refuses DNS rebinding, other names for this machine and other ports.
    if (req.headers.host !== `127.0.0.1:${port}`) return sendError(res, 421, "HOST_REJECTED");
    const url = req.url ?? "";
    const method = req.method ?? "";
    if (url === "/" || url === "/demo" || url === "/healthz" || assets.has(url)) {
      if (method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", { Allow: "GET" });
      if (url === "/") return rightsHeld() ? send(res, 409, "text/html; charset=utf-8", HELD_PAGE) : send(res, 200, "text/html; charset=utf-8", html);
      if (url === "/demo") return send(res, 200, "text/html; charset=utf-8", demoHtml);
      if (url === "/healthz") return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ apiVersion: API_VERSION, status: "ok" }));
      const a = assets.get(url) as { body: Buffer; type: string };
      return send(res, 200, a.type, a.body);
    }
    const events = url.match(EVENTS_ROUTE);
    if (events !== null) {
      if (method !== "GET") return sendError(res, 405, "METHOD_NOT_ALLOWED", { Allow: "GET" });
      // EventSource cannot send the CSRF header. The stream carries only a version number, so it needs no token, but a
      // page of another origin or site may not open it (no CORS header is ever sent either).
      if (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${port}`) return sendError(res, 403, "ORIGIN_REJECTED");
      const site = req.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin") return sendError(res, 403, "SITE_REJECTED");
      if (!String(req.headers.accept ?? "").includes("text/event-stream")) return sendError(res, 406, "NOT_ACCEPTABLE");
      return openStream(req, res, events[1] ?? null);
    }
    if (url !== "/api/preview" && url !== "/api/demo") return sendError(res, 404, "NOT_FOUND");
    if (method !== "POST") return sendError(res, 405, "METHOD_NOT_ALLOWED", { Allow: "POST" });
    if (req.headers.origin !== `http://127.0.0.1:${port}`) return sendError(res, 403, "ORIGIN_REJECTED");
    if (req.headers[CSRF_HEADER] !== token) return sendError(res, 403, "CSRF_REJECTED");
    const type = (req.headers["content-type"] ?? "").toLowerCase().replace(/\s+/g, "");
    if (type !== "application/json" && type !== "application/json;charset=utf-8") return sendError(res, 415, "CONTENT_TYPE_REJECTED");
    const declared = Number(req.headers["content-length"] ?? "0");
    if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) {
      res.setHeader("Connection", "close");
      return sendError(res, 413, "BODY_TOO_LARGE");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on("data", (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        res.setHeader("Connection", "close");
        sendError(res, 413, "BODY_TOO_LARGE");
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      } catch {
        return sendError(res, 400, "INVALID_UTF8");
      }
      // Any internal failure answers 500 with no content (fail closed) instead of leaving the request open.
      try {
        if (url === "/api/demo") return handleDemo(res, text, tabOf(req));
        const parsed = parsePreviewRequest(text);
        if (!parsed.ok) return sendError(res, 400, parsed.reason);
        if (rightsHeld()) return sendError(res, 409, "RIGHTS_WITHHELD");
        const body = buildPreviewResponse(runScenario(trusted, parsed.scenarioId), baseline);
        send(res, 200, "application/json; charset=utf-8", JSON.stringify(body));
      } catch {
        if (!res.headersSent) sendError(res, 500, "INTERNAL_ERROR");
      }
    });
    req.on("error", () => {
      done = true;
    });
  };

  // requireHostHeader is off so that a missing Host meets the same exact-Host rule (421) as a wrong one.
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 10_000, requireHostHeader: false }, handle);
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen({ port: 0, host: "127.0.0.1", exclusive: true }, () => ok());
  });
  const address = server.address();
  if (address === null || typeof address === "string" || address.address !== "127.0.0.1") throw new Error("viewer must listen on 127.0.0.1 only");
  port = address.port;
  return {
    server, port, origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((ok) => {
      server.close(() => ok());
      server.closeAllConnections();
    }),
  };
}

// CLI: start, print the actual address, stop cleanly on Ctrl+C or SIGTERM.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const v = await startViewer();
  console.log(`D2-V0 local viewer (loopback only, not published): ${v.origin}/`);
  console.log("Press Ctrl+C to stop.");
  const stop = (): void => {
    v.close().then(() => {
      console.log("D2-V0 viewer stopped.");
      process.exit(0);
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
