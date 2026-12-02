// R2.2 authoring MVP server (ADR-0015). Loopback only (127.0.0.1), zero dependencies. It owns every session, every
// model call and every engine run; the browser only draws the JSON view with textContent. No credentials exist on this
// path: the only live provider is a local Ollama server on the same machine.
// Every POST must carry the exact Host, the same Origin, application/json, a body under 64 KiB and the session token.
// Run: node authoring/server.ts --port 8790 [--provider ollama|none] [--model gemma4:12b]
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateDraft } from "./generate.ts";
import { OllamaProvider, ollamaModelDigest } from "./provider.ts";
import type { GeneratorProvider } from "./provider.ts";
import { act, acceptDraft, initialState, view } from "./session.ts";
import type { AuthoringState } from "./session.ts";
import type { SourceRecord } from "./contract.ts";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "web");
const STATIC: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/app.css": "app.css" };
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BODY = 64 * 1024;
const MAX_SESSIONS = 32;

export const BLANK_RECORDS: SourceRecord[] = [
  { docId: "doc-a", label: "기록 A", title: "", text: "" },
  { docId: "doc-b", label: "기록 B", title: "", text: "" },
];

const rightsKey = (st: AuthoringState) => JSON.stringify([st.rights, st.rightsSincePrep]);
interface Session { state: AuthoringState; generating: AbortController | null; generationSeq: number }

export interface AuthoringServer { server: Server; port: number; close(): Promise<void> }

export async function startAuthoringServer(opts: { port?: number; provider: GeneratorProvider | null }): Promise<AuthoringServer> {
  const sessions = new Map<string, Session>();
  const provider = opts.provider;
  let port = 0;
  const server = createServer((req, res) => void handle(req, res));
  const send = (res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer", "Content-Security-Policy": CSP, "Cross-Origin-Resource-Policy": "same-origin" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage): Promise<string | null> => new Promise((ok) => {
    let n = 0;
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => { n += c.length; if (n <= MAX_BODY) parts.push(c); });
    req.on("end", () => ok(n > MAX_BODY ? null : Buffer.concat(parts).toString("utf8")));
    req.on("error", () => ok(null));
  });
  const viewOf = (s: Session) => ({ ...view(s.state), generating: s.generating !== null,
    provider: provider === null ? { available: false, kind: null, name: null, model: null, modelDigest: null } : { available: true, ...provider.info } });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = `127.0.0.1:${port}`;
    if (req.headers.host !== host) return send(res, 421, { error: "HOST_REJECTED" });
    const url = (req.url ?? "/").split("?")[0];
    if (req.method === "GET") {
      const f = STATIC[url];
      if (f === undefined || !existsSync(join(WEB, f))) return send(res, 404, { error: "NOT_FOUND" });
      return send(res, 200, readFileSync(join(WEB, f)), TYPES[f.split(".").pop() as string]);
    }
    if (req.method !== "POST") return send(res, 405, { error: "METHOD" });
    if (req.headers.origin !== `http://${host}`) return send(res, 403, { error: "ORIGIN_REJECTED" });
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "CONTENT_TYPE" });
    const text = await readBody(req);
    if (text === null) return send(res, 413, { error: "BODY_TOO_LARGE" });
    let body: Record<string, unknown>;
    try {
      const v = JSON.parse(text);
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("shape");
      body = v;
    } catch {
      return send(res, 400, { error: "BAD_JSON" });
    }
    if (url === "/api/session") {
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
      const id = randomBytes(18).toString("hex");
      const s: Session = { state: initialState(BLANK_RECORDS), generating: null, generationSeq: 0 };
      sessions.set(id, s);
      return send(res, 200, { session: id, view: viewOf(s) });
    }
    const sid = String(req.headers["x-authoring-session"] ?? "");
    const s = sessions.get(sid);
    if (s === undefined) return send(res, 401, { error: "NO_SESSION" });
    if (url === "/api/act") {
      const r = act(s.state, body);
      if (!r.ok) return send(res, 409, { error: r.code, view: viewOf(s) });
      s.state = r.state;
      return send(res, 200, { view: viewOf(s) });
    }
    if (url === "/api/generate") {
      if (provider === null) return send(res, 503, { error: "HOLD_LIVE_PROVIDER", view: viewOf(s) });
      if (s.generating !== null) return send(res, 409, { error: "GENERATION_IN_PROGRESS", view: viewOf(s) });
      const pre = act(s.state, { action: "STATE" });
      if (!pre.ok) return send(res, 409, { error: pre.code, view: viewOf(s) });
      if (s.state.rights["doc-a"] === "REVOKED" || s.state.rights["doc-b"] === "REVOKED") return send(res, 409, { error: "GENERATION_REFUSED_RIGHTS_REVOKED", view: viewOf(s) });
      if (s.state.records.some((r) => r.title.length < 2 || r.text.length < 40)) return send(res, 409, { error: "RECORDS_NOT_SET", view: viewOf(s) });
      const ac = new AbortController();
      s.generating = ac;
      s.generationSeq += 1;
      const records = structuredClone(s.state.records);
      const rightsAtStart = rightsKey(s.state);
      const t0 = Date.now();
      const out = await generateDraft(provider, records, s.state.language, ac.signal);
      s.generating = null;
      // Outcome log on stderr (run\authoring.log.err): a code and a duration only, never records, prompts or model text.
      const log = (code: string) => console.error(`${new Date().toISOString()} generate ${code} ${Date.now() - t0} ms`);
      // Anything that changed the rights while the model was running voids its answer (a late answer is never applied).
      if (rightsKey(s.state) !== rightsAtStart) { log("STALE_GENERATION_RIGHTS_CHANGED"); return send(res, 409, { error: "STALE_GENERATION_RIGHTS_CHANGED", view: viewOf(s) }); }
      if (!out.ok) { log(`${out.code} ${out.detail}`); return send(res, 502, { error: out.code, detail: out.detail, view: viewOf(s) }); }
      const r = acceptDraft(s.state, out.draft, out.sourceSetSha256);
      if (!r.ok) { log(r.code); return send(res, 409, { error: r.code, view: viewOf(s) }); }
      log(`OK ${out.draft.status}`);
      s.state = r.state;
      return send(res, 200, { view: viewOf(s) });
    }
    return send(res, 404, { error: "NOT_FOUND" });
  }
  await new Promise<void>((ok) => server.listen(opts.port ?? 0, "127.0.0.1", () => ok()));
  port = (server.address() as { port: number }).port;
  return { server, port, close: () => new Promise((ok) => server.close(() => ok())) };
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
  const kind = arg("--provider") ?? "ollama";
  const model = arg("--model") ?? "gemma4:12b";
  let provider: GeneratorProvider | null = null;
  if (kind === "ollama") provider = new OllamaProvider(model, await ollamaModelDigest(model));
  const s = await startAuthoringServer({ port: Number(arg("--port") ?? 0), provider });
  console.log(`authoring: http://127.0.0.1:${s.port}/  provider=${provider === null ? "none (HOLD_LIVE_PROVIDER)" : `${provider.info.name}/${provider.info.model} digest=${provider.info.modelDigest ?? "unknown"}`}`);
}
