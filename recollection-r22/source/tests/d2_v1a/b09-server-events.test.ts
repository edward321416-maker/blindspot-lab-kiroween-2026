// DEV1 B09 (ADR-0011): server-to-browser invalidation over GET /api/events (server-sent events). A stream gets the current
// demo state version when it opens and a new one after every change, except a change made by the tab that owns the stream.
// A message is { kind, stateVersion } only: no content, no token and no decision. The CSRF-checked API stays the only
// source of what a page shows, and the rights hold of patch A still applies to every route.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { CSP, startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { preview, raw, tokenOf } from "../helpers/d2_v0-http.ts";
import { demoPost } from "../helpers/d2_v1a-steps.ts";

const LEDGER_TEXT = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service."];
const KIND = "recollection-demo-state";
const TAB_A = "0123456789abcdef0123456789abcdef";
const TAB_B = "fedcba9876543210fedcba9876543210";
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

let v: Viewer;
let token: string;
before(async () => {
  v = await startViewer();
  token = await tokenOf(v.port);
});
after(async () => {
  await v.close();
});

interface Stream {
  status: number;
  headers: IncomingHttpHeaders;
  body: () => string;
  next: (ms?: number) => Promise<Record<string, unknown> | null>;
  ended: Promise<void>;
  close: () => void;
}

/** Open GET <path> and resolve at the response head; messages are parsed as they arrive. Never waits for the end. */
function stream(port: number, path = "/api/events", headers: Record<string, string> = {}, method = "GET"): Promise<Stream> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, setHost: false,
      headers: { Host: `127.0.0.1:${port}`, Accept: "text/event-stream", ...headers } }, (res) => {
      let all = "";
      let buf = "";
      const queue: string[] = [];
      const waiting: ((m: string) => void)[] = [];
      let done: () => void = () => undefined;
      const ended = new Promise<void>((r) => { done = r; });
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        all += c;
        buf += c;
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const data = buf.slice(0, i).split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
          buf = buf.slice(i + 2);
          if (data === "") continue;
          const w = waiting.shift();
          if (w !== undefined) w(data);
          else queue.push(data);
        }
      });
      res.on("close", () => done());
      req.on("close", () => done());
      ok({
        status: res.statusCode ?? 0, headers: res.headers, body: () => all, ended,
        next: (ms = 1500) => new Promise((resolve) => {
          const q = queue.shift();
          if (q !== undefined) return resolve(JSON.parse(q));
          const h = (m: string) => {
            clearTimeout(timer);
            resolve(JSON.parse(m));
          };
          const timer = setTimeout(() => {
            waiting.splice(waiting.indexOf(h), 1);
            resolve(null);
          }, ms);
          waiting.push(h);
        }),
        close: () => req.destroy(),
      });
    });
    req.on("error", (e) => fail(e));
    req.end();
  });
}

async function change(action: string, tab?: string, extra: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const r = await demoPost(v.port, token, JSON.stringify({ action, ...extra }), tab === undefined ? {} : { "X-ReCollection-Tab": tab });
  assert.equal(r.status, 200, `${action} ${r.text}`);
  return r.json as Record<string, any>;
}
const baseline = () => preview(v.port, token, JSON.stringify({ scenarioId: "BASELINE_QUOTE" }));

test("B09 a stream opens with the current version and gets one message per change; it carries no content, token or decision", { timeout: 30_000 }, async () => {
  await change("RESET");
  const s = await stream(v.port);
  try {
    assert.equal(s.status, 200);
    assert.equal(s.headers["content-type"], "text/event-stream; charset=utf-8");
    assert.equal(s.headers["cache-control"], "no-store");
    assert.equal(s.headers["content-security-policy"], CSP);
    assert.equal(s.headers["x-content-type-options"], "nosniff");
    assert.equal(s.headers["cross-origin-resource-policy"], "same-origin");
    assert.equal(s.headers["access-control-allow-origin"], undefined);
    assert.equal(s.headers["set-cookie"], undefined);
    const now = await change("STATE");
    assert.deepEqual(await s.next(), { kind: KIND, stateVersion: now.stateVersion });
    assert.equal(await s.next(300), null, "STATE changes nothing, so nothing is sent");
    const revoked = await change("REVOKE_RIGHTS");
    assert.deepEqual(await s.next(), { kind: KIND, stateVersion: revoked.stateVersion });
    // The message is a signal only: the server keeps deciding, and the rights hold of patch A still applies.
    assert.equal((await baseline()).status, 409);
    assert.equal((await raw(v.port, { path: "/", headers: { Host: `127.0.0.1:${v.port}` } })).status, 409);
    const st = await change("STATE");
    assert.equal(st.b5.kind, "BLOCKED");
    assert.equal(st.questions.length, 0);
    const restored = await change("RESTORE_RIGHTS");
    assert.deepEqual(await s.next(), { kind: KIND, stateVersion: restored.stateVersion });
    assert.equal((await baseline()).status, 409, "a restoration alone keeps the hold, whatever the stream said");
    const body = s.body();
    assert.match(body, /^retry: 1000\n/);
    assert.equal(body.includes(token), false);
    for (const x of LEDGER_TEXT) assert.equal(body.includes(x), false, x);
    for (const line of body.split("\n").filter((l) => l.startsWith("data: "))) {
      assert.deepEqual(Object.keys(JSON.parse(line.slice(6))).sort(), ["kind", "stateVersion"]);
    }
  } finally {
    s.close();
  }
  await change("RESET");
});

test("B09 a tab is not told about its own change; every other stream is, and a missing or malformed tab id excludes nobody", { timeout: 30_000 }, async () => {
  const a = await stream(v.port, `/api/events?tab=${TAB_A}`);
  const b = await stream(v.port, `/api/events?tab=${TAB_B}`);
  const c = await stream(v.port);
  try {
    for (const s of [a, b, c]) assert.equal(s.status, 200);
    const start = (await a.next()) as { stateVersion: number };
    assert.deepEqual(await b.next(), start);
    assert.deepEqual(await c.next(), start);
    const own = await change("REVOKE_RIGHTS", TAB_A);
    assert.deepEqual(await b.next(), { kind: KIND, stateVersion: own.stateVersion });
    assert.deepEqual(await c.next(), { kind: KIND, stateVersion: own.stateVersion });
    assert.equal(await a.next(300), null, "tab A learns its own change from its answer");
    const ext = await change("RESTORE_RIGHTS");
    for (const s of [a, b, c]) assert.deepEqual(await s.next(), { kind: KIND, stateVersion: ext.stateVersion });
    const bad = await change("RESET", "ZZZ-not-a-tab");
    for (const s of [a, b, c]) assert.deepEqual(await s.next(), { kind: KIND, stateVersion: bad.stateVersion });
  } finally {
    for (const s of [a, b, c]) s.close();
  }
});

test("B09 the stream refuses another host, origin or site, other methods, a missing Accept and malformed paths", { timeout: 30_000 }, async () => {
  const origin = `http://127.0.0.1:${v.port}`;
  const cases: [string, Record<string, string>, number, string?][] = [
    ["/api/events", { Host: `localhost:${v.port}` }, 421],
    ["/api/events", { Origin: "http://127.0.0.1:9" }, 403],
    ["/api/events", { Origin: "null" }, 403],
    ["/api/events", { Origin: origin }, 200],
    ["/api/events", { "Sec-Fetch-Site": "same-site" }, 403],
    ["/api/events", { "Sec-Fetch-Site": "cross-site" }, 403],
    ["/api/events", { "Sec-Fetch-Site": "none" }, 403],
    ["/api/events", { "Sec-Fetch-Site": "same-origin" }, 200],
    ["/api/events", { Accept: "*/*" }, 406],
    ["/api/events", {}, 405, "POST"],
    ["/api/events", {}, 405, "HEAD"],
    ["/api/events/x", {}, 404],
    ["/api/events?tab=", {}, 404],
    [`/api/events?tab=${TAB_A.toUpperCase()}`, {}, 404],
    [`/api/events?tab=${TAB_A.slice(1)}`, {}, 404],
    [`/api/events?tab=${TAB_A}&x=1`, {}, 404],
    ["/api/events?x=1", {}, 404],
    [`/api/events?tab=${TAB_A}`, {}, 200],
  ];
  for (const [path, headers, want, method] of cases) {
    const s = await stream(v.port, path, headers, method ?? "GET");
    s.close();
    assert.equal(s.status, want, `${method ?? "GET"} ${path} ${JSON.stringify(headers)}`);
  }
});

test("B09 at most 16 streams are open at once; the 17th gets 503 and a closed stream frees its slot", { timeout: 30_000 }, async () => {
  const open: Stream[] = [];
  try {
    for (let i = 0; i < 16; i++) open.push(await stream(v.port));
    for (const s of open) assert.equal(s.status, 200);
    const extra = await stream(v.port);
    extra.close();
    assert.equal(extra.status, 503);
    const first = open.shift() as Stream;
    first.close();
    await first.ended;
    await sleep(100);
    const again = await stream(v.port);
    open.push(again);
    assert.equal(again.status, 200);
  } finally {
    for (const s of open) s.close();
  }
  await sleep(100);
});

test("B09 stopping the viewer ends every open stream at once", { timeout: 30_000 }, async () => {
  const w = await startViewer();
  let open = true;
  try {
    const s = await stream(w.port);
    assert.equal(s.status, 200);
    assert.notEqual(await s.next(), null);
    const t0 = Date.now();
    await w.close();
    open = false;
    await s.ended;
    assert.ok(Date.now() - t0 < 1000, "the stream ended when the server stopped");
  } finally {
    if (open) await w.close();
  }
});
