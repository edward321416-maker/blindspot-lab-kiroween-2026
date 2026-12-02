// D2-V1A HTTP cases: the frozen declarative steps run against the real loopback server (genuine B1->B5.2 per request).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { raw, tokenOf } from "../helpers/d2_v0-http.ts";
import { caseOf, demoPost, runSteps, V1A } from "../helpers/d2_v1a-steps.ts";

let v: Viewer;
let token: string;
before(async () => {
  v = await startViewer();
  token = await tokenOf(v.port);
});
after(async () => {
  await v.close();
});

for (const id of ["Q01", "Q02", "Q03", "Q05", "Q06", "E01", "E02", "E03", "E05", "E06", "R01", "R02", "R03", "R04"]) {
  test(`D2-V1A ${id} ${caseOf(id).title} (HTTP steps)`, async () => {
    const { problems } = await runSteps(v.port, token, id);
    assert.deepEqual(problems, []);
  });
}

test("D2-V1A U05 Host, Origin, CSRF, content type, size, method and preflight guard the new page and endpoint", async () => {
  const n = caseOf("U05").node as Record<string, any>;
  const fill = (s: string) => s.replace("{port}", String(v.port));
  const ok = JSON.stringify({ action: "STATE" });
  assert.equal((await raw(v.port, { path: "/demo", headers: { Host: `127.0.0.1:${v.port}` } })).status, 200);
  for (const h of n.hostRejected) {
    assert.equal((await raw(v.port, { path: "/demo", headers: { Host: fill(h) } })).status, n.hostStatus, h);
    assert.equal((await demoPost(v.port, token, ok, { Host: fill(h) })).status, n.hostStatus, h);
  }
  for (const o of n.originRejected) assert.equal((await demoPost(v.port, token, ok, { Origin: o })).status, n.originStatus, String(o));
  for (const t of n.csrfRejected) assert.equal((await demoPost(v.port, token, ok, { "X-ReCollection-CSRF": t })).status, n.csrfStatus, String(t));
  assert.equal((await demoPost(v.port, token, ok, { "Content-Type": "text/plain" })).status, n.contentTypeStatus);
  assert.equal((await demoPost(v.port, token, "x".repeat(1025))).status, n.oversizedStatus);
  assert.equal((await raw(v.port, { path: "/api/demo", headers: { Host: `127.0.0.1:${v.port}` } })).status, n.getDemoApiStatus);
  const pre = await raw(v.port, { method: "OPTIONS", path: "/api/demo", headers: { Host: `127.0.0.1:${v.port}`, Origin: "http://evil.example", "Access-Control-Request-Method": "POST" } });
  assert.equal(pre.status, n.preflightStatus);
  const r = await demoPost(v.port, token, ok);
  assert.equal(r.status, 200);
  assert.equal(r.headers["access-control-allow-origin"], undefined);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.equal(r.headers["set-cookie"], undefined);
  for (const a of ["/assets/demo-app.js", "/assets/demo-render.js", "/assets/demo.css"]) {
    assert.equal((await raw(v.port, { path: a, headers: { Host: `127.0.0.1:${v.port}` } })).status, 200, a);
  }
  // Unknown actions and extra fields never reach the state machine.
  for (const b of [{ action: "PUBLISH" }, { action: "STATE", approved: true }, { action: "RESET", text: "<b>x</b>" }, { action: "DEMO_MARK_REVIEWED" }]) {
    assert.equal((await demoPost(v.port, token, JSON.stringify(b))).status, 400, JSON.stringify(b));
  }
  assert.ok(V1A.contract.actions.includes("STATE"));
});
