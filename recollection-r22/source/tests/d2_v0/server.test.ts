// D2-V0 loopback server: node-layer checks of the 24 frozen cases (T, S, L). Browser-layer checks run in
// tools/local-viewer/browser-qa.ts. Expected values are read from the frozen tests/fixtures/d2_v0/D2_V0_CASES.json.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalSha256 } from "../../src/contract/jcs.ts";
import { buildPreviewResponse, guardOutput } from "../../src/local-viewer/api.ts";
import { runScenario, SCENARIO_IDS } from "../../src/local-viewer/scenarios.ts";
import type { ScenarioRun } from "../../src/local-viewer/scenarios.ts";
import { CSP, loadTrusted, startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { CASES, expectOf, preview, raw, tokenOf } from "../helpers/d2_v0-http.ts";
import { ROOT } from "../helpers/fixtures.ts";

let v: Viewer;
let token: string;
const body = (id: string): string => JSON.stringify({ scenarioId: id });
const S = CASES.api.status;

before(async () => {
  v = await startViewer();
  token = await tokenOf(v.port);
});
after(async () => {
  await v.close();
});

for (const id of ["T01", "T02", "T03", "T04", "T05", "T06"]) {
  test(`D2-V0 ${id} ${String(expectOf(id).scenarioId)}: actual B5.2 result over HTTP`, async () => {
    const e = expectOf(id);
    const r = await preview(v.port, token, body(e.scenarioId as string));
    assert.equal(r.status, e.http);
    const j = r.json as Record<string, any>;
    assert.equal(j.kind, e.kind);
    assert.equal(j.blocks.length, e.blocks);
    if (e.blockKinds !== undefined) assert.deepEqual(j.blocks.map((b: { kind: string }) => b.kind), e.blockKinds);
    assert.deepEqual(j.review.pendingSinks, e.pending);
    assert.deepEqual(j.review.codes, e.codes);
    assert.deepEqual(j.review.guardFailures, []);
    assert.equal(j.evidence.b2Verdict, e.b2Verdict);
    assert.equal(j.evidence.b5OutputDigest, e.b5OutputDigest);
    assert.equal(j.evidence.sourceDigest, e.sourceDigest);
    assert.equal(j.evidence.b4RecordSha256, e.b4RecordSha256);
    if (e.snapshotSha256 !== undefined) assert.equal(j.evidence.snapshotSha256, e.snapshotSha256);
    assert.equal(j.demoSimulation, true);
    assert.equal(j.publishable, false);
    assert.equal(j.historicalTruthVerified, false);
    const { responseDigest, ...rest } = j;
    assert.equal(canonicalSha256(rest), responseDigest);
    for (const s of (e.domExcludes as string[] | undefined) ?? []) assert.equal(r.text.includes(s), false, `response leaks ${s}`);
  });
}

test("D2-V0 S01 approval or forged status in the request is refused and never bypasses B5.2", async () => {
  const e = expectOf("S01");
  for (const b of e.rejectedBodies as unknown[]) {
    const r = await preview(v.port, token, JSON.stringify(b));
    assert.equal(r.status, e.http, JSON.stringify(b));
    assert.equal((r.json as Record<string, unknown>).blocks, undefined);
  }
  const after = await preview(v.port, token, body(e.afterwardsScenario as string));
  assert.equal((after.json as { kind: string }).kind, e.afterwardsKind);
});

test("D2-V0 S04 responses and served assets carry no URL, image or media reference", async () => {
  const e = expectOf("S04");
  const texts: string[] = [];
  for (const id of SCENARIO_IDS) texts.push((await preview(v.port, token, body(id))).text);
  for (const t of texts) for (const s of e.responsesContainNo as string[]) assert.equal(t.includes(s), false, s);
  for (const f of ["viewer/app.js", "viewer/render.js", "viewer/style.css", "viewer/index.html"]) {
    const t = readFileSync(join(ROOT, f), "utf8");
    assert.equal(/https?:\/\/|url\(|@import|<img|<iframe|<video|<audio|<object|<embed/i.test(t), false, f);
  }
});

test("D2-V0 S05 Host, Origin, CSRF and preflight are enforced on a loopback-only socket", async () => {
  const e = expectOf("S05");
  const addr = v.server.address() as { address: string };
  assert.equal(addr.address, e.bindAddress);
  const fill = (s: string): string => s.replace("{port}", String(v.port)).replace("{otherPort}", String(v.port === 65535 ? 1 : v.port + 1));
  for (const h of e.hostRejected as string[]) {
    assert.equal((await raw(v.port, { headers: { Host: fill(h) } })).status, e.hostStatus, h);
    assert.equal((await preview(v.port, token, body("BASELINE_QUOTE"), { Host: fill(h) })).status, e.hostStatus, h);
  }
  assert.equal((await raw(v.port, {})).status, e.hostStatus, "missing Host");
  for (const o of e.originRejected as (string | null)[]) {
    const r = await preview(v.port, token, body("BASELINE_QUOTE"), { Origin: o === null ? null : fill(o) });
    assert.equal(r.status, e.originStatus, String(o));
  }
  for (const t of e.csrfRejected as (string | null)[]) {
    assert.equal((await preview(v.port, token, body("BASELINE_QUOTE"), { "X-ReCollection-CSRF": t })).status, e.csrfStatus, String(t));
  }
  const pre = await raw(v.port, { method: "OPTIONS", path: "/api/preview", headers: { Host: `127.0.0.1:${v.port}`, Origin: "http://evil.example",
    "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-recollection-csrf" } });
  assert.equal(pre.status, e.preflightStatus);
  for (const id of SCENARIO_IDS) {
    const r = await preview(v.port, token, body(id));
    assert.equal(r.headers["access-control-allow-origin"], undefined);
    assert.equal(r.headers["content-security-policy"], CSP);
  }
  assert.equal(pre.headers["access-control-allow-origin"], undefined);
  assert.equal(CSP, CASES.api.csp);
  // A non-loopback address of this machine must not reach the socket.
  const lan = Object.values(networkInterfaces()).flat().find((i) => i !== undefined && i.family === "IPv4" && !i.internal);
  if (lan !== undefined) {
    const refused = await new Promise<boolean>((ok) => {
      const s = connect({ host: lan.address, port: v.port });
      s.once("connect", () => {
        s.destroy();
        ok(false);
      });
      s.once("error", () => ok(true));
      s.setTimeout(2000, () => {
        s.destroy();
        ok(true);
      });
    });
    assert.equal(refused, e.lanAddressRefused, lan.address);
  }
});

test("D2-V0 S06 unknown scenario, extra fields, malformed, oversized and mistyped requests are rejected", async () => {
  const e = expectOf("S06");
  for (const b of e.badRequest400 as string[]) assert.equal((await preview(v.port, token, b)).status, S.badRequest, b);
  assert.equal((await preview(v.port, token, "x".repeat(e.oversizedBytes as number))).status, e.oversizedStatus);
  for (const t of e.wrongContentTypes as (string | null)[]) assert.equal((await preview(v.port, token, body("BASELINE_QUOTE"), { "Content-Type": t })).status, e.contentTypeStatus, String(t));
  assert.equal((await raw(v.port, { path: "/api/preview", headers: { Host: `127.0.0.1:${v.port}` } })).status, e.getPreviewStatus);
  for (const p of e.notFound404 as string[]) assert.equal((await raw(v.port, { path: p, headers: { Host: `127.0.0.1:${v.port}` } })).status, S.notFound, p);
});

test("D2-V0 L03 every response is no-store and sets no cookie; client code uses no storage", async () => {
  const e = expectOf("L03");
  const replies = [
    await raw(v.port, { headers: { Host: `127.0.0.1:${v.port}` } }),
    await raw(v.port, { path: "/assets/app.js", headers: { Host: `127.0.0.1:${v.port}` } }),
    await raw(v.port, { path: "/healthz", headers: { Host: `127.0.0.1:${v.port}` } }),
    await preview(v.port, token, body("BASELINE_QUOTE")),
    await preview(v.port, token, "{}"),
    await raw(v.port, { headers: { Host: "evil.example" } }),
  ];
  for (const r of replies) {
    assert.equal(r.headers["cache-control"], e.cacheControl);
    assert.equal(r.headers["set-cookie"], undefined);
  }
  for (const f of ["viewer/app.js", "viewer/render.js"]) {
    const t = readFileSync(join(ROOT, f), "utf8");
    for (const api of e.forbiddenClientApis as string[]) assert.equal(t.includes(api), false, `${f} uses ${api}`);
  }
});

test("D2-V0 L04 tampered digest, version, flags, text, quote or register hash fail closed in the guard", () => {
  const e = expectOf("L04");
  const trusted = loadTrusted();
  const baseline = runScenario(trusted, "BASELINE_QUOTE");
  assert.deepEqual(guardOutput(baseline), []);
  const rehash = (o: Record<string, unknown>): void => {
    const { outputDigest: _d, ...b } = o;
    o.outputDigest = canonicalSha256(b);
  };
  const tamper: Record<string, (o: any) => void> = {
    OUTPUT_DIGEST: (o) => { o.outputDigest = "0".repeat(64); },
    POLICY_VERSION: (o) => { o.policyVersion = "visitor-output-0.0"; rehash(o); },
    PUBLISHABLE_TRUE: (o) => { o.publishable = true; rehash(o); },
    UNTRUSTED_DISPLAY_TEXT: (o) => { o.blocks[2].display.text = "Approved by the curator."; rehash(o); },
    QUOTE_NOT_SNAPSHOT_SLICE: (o) => { o.blocks[5].display.quote = "The plan proves the line opened."; rehash(o); },
    REGISTER_HASH: (o) => { o.bindings.registerSha256 = "1".repeat(64); rehash(o); },
  };
  assert.deepEqual(Object.keys(tamper), e.guardTampers);
  for (const [name, f] of Object.entries(tamper)) {
    const run = runScenario(trusted, "BASELINE_QUOTE") as ScenarioRun;
    f(run.output as unknown);
    assert.ok(guardOutput(run).length > 0, name);
    const resp = buildPreviewResponse(run, baseline);
    assert.equal(resp.kind, e.guardKind, name);
    assert.deepEqual(resp.blocks, [], name);
    assert.deepEqual(resp.review.codes, [e.guardCode], name);
  }
});

test("D2-V0 L05 each request re-runs the genuine chain; changed source and rights move the source digest", async () => {
  const e = expectOf("L05");
  const trusted = loadTrusted();
  const baseline = runScenario(trusted, "BASELINE_QUOTE");
  for (const id of SCENARIO_IDS) {
    const a = (await preview(v.port, token, body(id))).json as Record<string, any>;
    const b = (await preview(v.port, token, body(id))).json as Record<string, any>;
    assert.deepEqual(a, b, `${id} deterministic`);
    const independent = buildPreviewResponse(runScenario(trusted, id), baseline);
    assert.deepEqual(a, JSON.parse(JSON.stringify(independent)), `${id} equals an independent in-process recompute`);
  }
  for (const id of e.sourceDigestDiffersFromBaseline as string[]) {
    const j = (await preview(v.port, token, body(id))).json as Record<string, any>;
    assert.notEqual(j.evidence.sourceDigest, j.evidence.baseline.sourceDigest, id);
  }
  // A tampered trusted input is refused at startup (fail closed), never served.
  const dir = mkdtempSync(join(tmpdir(), "d2v0-"));
  try {
    for (const p of ["viewer", "reports/evidence/D2_V0_CASES_FROZEN_MANIFEST.json", "tests/fixtures/b5_2", "tests/fixtures/d2_v0", "reports/evidence/B5_2_CASES_FROZEN_MANIFEST.json"]) {
      cpSync(join(ROOT, p), join(dir, p), { recursive: true });
    }
    const snap = join(dir, "tests/fixtures/b5_2/arc-snapshot-v1.json");
    writeFileSync(snap, readFileSync(snap, "utf8").replace("NOT_RECORDED", "IN_SERVICE"));
    await assert.rejects(() => startViewer({ root: dir }), /does not match the frozen manifest/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D2-V0 L06 clean shutdown leaves no listening socket; the server has no write or process APIs", async () => {
  const e = expectOf("L06");
  const w = await startViewer();
  const port = w.port;
  assert.equal((await raw(port, { path: "/healthz", headers: { Host: `127.0.0.1:${port}` } })).status, 200);
  await w.close();
  assert.equal(w.server.listening, false);
  const refused = await new Promise<boolean>((ok) => {
    const s = connect({ host: "127.0.0.1", port });
    s.once("connect", () => {
      s.destroy();
      ok(false);
    });
    s.once("error", () => ok(true));
  });
  assert.equal(refused, e.connectionRefusedAfterClose);
  const src = readFileSync(join(ROOT, "tools/local-viewer/server.ts"), "utf8");
  for (const api of e.forbiddenServerApis as string[]) assert.equal(src.includes(api), false, api);
  for (const f of ["src/local-viewer/scenarios.ts", "src/local-viewer/api.ts"]) {
    const t = readFileSync(join(ROOT, f), "utf8");
    for (const re of [/from "node:/, /\bfetch\(/, /\beval\(/, /new Function/, /\bimport\(/, /Date\.now/, /new Date/, /Math\.random/, /\bprocess\./]) {
      assert.equal(re.test(t), false, `${f} matches ${re}`);
    }
  }
});
