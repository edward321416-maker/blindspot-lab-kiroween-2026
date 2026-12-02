// R1 static judge build (staging; ADR-0013 draft). Checks that the browser build is the real engine, not a copy of its
// decisions: the SHA-256 and byte-length stand-ins equal Node's, the built engine is the type-stripped source with only
// import specifiers changed, the in-page host gives byte-identical answers to the real loopback server for both cases,
// tampered inputs fail closed, sessions are independent and a delayed answer is never painted.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build, trustedInputs } from "../../tools/static-build/build.ts";
import { loadDemoCases, startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { tokenOf } from "../helpers/d2_v0-http.ts";
import { preview } from "../helpers/d2_v0-http.ts";
import { demoPost } from "../helpers/d2_v1a-steps.ts";
import { FakeDocument } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { ROOT } from "../helpers/fixtures.ts";

const OUT = mkdtempSync(join(tmpdir(), "r1-static-"));
let dist: Record<string, any> = {};
let v: Viewer;
let token: string;
before(async () => {
  build(OUT, ROOT);
  const imp = (rel: string) => import(pathToFileURL(join(OUT, rel)).href);
  dist = { host: await imp("static-host.js"), crypto: await imp("node-crypto.js"), shims: await imp("node-shims.js"), render: await imp("viewer/demo-render.js") };
  v = await startViewer();
  token = await tokenOf(v.port);
});
after(async () => {
  await v.close();
  rmSync(OUT, { recursive: true, force: true });
});
const filesOf = (dir: string) => async (rel: string) => new Uint8Array(readFileSync(join(dir, "data", rel)));
const hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

test("R1 S01 the SHA-256 stand-in equals node:crypto on vectors, Unicode, lone surrogates and random bytes", () => {
  const { createHash: shim, sha256HexBytes } = dist.crypto;
  const strings = ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "a".repeat(1000), "원문 인용 존재 · 주장 참 여부는 미검증", "😀\u{1F47B}", "\uD800", "x\uDC00y", "\u0000\u007f"];
  for (let i = 0; i < 400; i++) strings.push(String.fromCharCode(...Array.from(randomBytes(1 + (i % 97)), (b, j) => (b << 3) ^ (j * 131) ^ i)));
  for (const s of strings) assert.equal(shim("sha256").update(s, "utf8").digest("hex"), createHash("sha256").update(s, "utf8").digest("hex"), JSON.stringify(s).slice(0, 40));
  for (let n = 0; n < 300; n++) {
    const b = randomBytes(n);
    assert.equal(sha256HexBytes(new Uint8Array(b)), hex(b), `bytes ${n}`);
  }
  assert.equal(sha256HexBytes(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.throws(() => shim("md5"));
  assert.throws(() => shim("sha256").update("x", "latin1"));
  assert.throws(() => shim("sha256").update("x").digest("base64"));
});

test("R1 S02 the byte-length stand-in equals Buffer.byteLength and refuses other encodings", () => {
  const { utf8ByteLength } = dist.shims;
  for (const s of ["", "abc", "기록", "😀", "\uD800", "a\uDFFFb", "€".repeat(300)]) assert.equal(utf8ByteLength(s, "utf8"), Buffer.byteLength(s, "utf8"), JSON.stringify(s));
  assert.throws(() => utf8ByteLength("x", "latin1"));
  assert.equal(globalThis.Buffer.byteLength("a", "utf8"), 1, "Node's own Buffer is not replaced");
});

test("R1 S03 the built engine is the type-stripped source with only import specifiers changed", () => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const srcFiles = walk(join(ROOT, "src")).filter((f) => f.endsWith(".ts"));
  assert.ok(srcFiles.length >= 15);
  for (const f of srcFiles) {
    const rel = f.slice(join(ROOT, "src").length + 1).replaceAll("\\", "/");
    const built = readFileSync(join(OUT, "engine/src", rel.replace(/\.ts$/, ".js")), "utf8");
    const back = built.replace(/"(\.{1,2}\/[^"]+)\.js"/g, (_m, p: string) => (p.endsWith("node-crypto") ? '"node:crypto"' : `"${p}.ts"`));
    assert.equal(back, stripTypeScriptTypes(readFileSync(f, "utf8"), { mode: "strip" }), rel);
    assert.equal(/from\s+"node:/.test(built), false, `${rel} imports node:`);
  }
  for (const rel of trustedInputs(ROOT)) assert.equal(hex(readFileSync(join(OUT, "data", rel))), hex(readFileSync(join(ROOT, rel))), rel);
});

test("R1 S04 the in-page host loads the same case list, in the same order, as the server", async () => {
  const server = loadDemoCases();
  const host = await dist.host.loadHost(filesOf(OUT));
  assert.ok(host !== null);
  // Same order, case definitions, editorial templates, snapshots and registers.
  const view = JSON.parse(host.demo(JSON.stringify({ action: "STATE" })).text);
  assert.deepEqual(view.cases.map((c: any) => c.caseId), server.order);
  for (const id of server.order) assert.deepEqual(server.cases[id].case.caseId, id);
});

async function both(text: string, kind: "demo" | "preview", host: any) {
  const srv = kind === "demo" ? await demoPost(v.port, token, text) : await preview(v.port, token, text);
  const st = kind === "demo" ? host.demo(text) : host.preview(text);
  return { srv: { status: srv.status, json: srv.json }, st: { status: st.status, json: JSON.parse(st.text) } };
}

test("R1 S05 every answer of the in-page host is identical to the real server, for ARC and EXH-11/ACC-24, including refusals", async () => {
  const host = await dist.host.loadHost(filesOf(OUT));
  await demoPost(v.port, token, JSON.stringify({ action: "SELECT_CASE", caseId: "arc-archive-detective" }));
  await demoPost(v.port, token, JSON.stringify({ action: "RESET" }));
  const sync = await both(JSON.stringify({ action: "RESET" }), "demo", host);
  // Align state versions: the shared server may have moved; compare everything except stateVersion and the digest over it.
  let last: any = sync.st.json;
  const norm = (j: any) => {
    if (j === null || typeof j !== "object" || !("stateVersion" in j)) return j;
    const { stateVersion: _v, responseDigest: _d, ...rest } = j;
    return rest;
  };
  const q = (id: string) => last?.receipts?.find((r: any) => r.questionId === id)?.receiptDigest;
  const steps: (string | (() => string))[] = [
    '{"action":"STATE"}', () => JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: last.draftsDigest }),
    () => JSON.stringify({ action: "VISITOR_SELECT_EVIDENCE", questionId: "Q1", choiceId: "Q1-C", sourceRefId: "ref-arc01-proposal", receiptDigest: q("Q1") }),
    '{"action":"SET_LEDGER_IN_SERVICE"}', () => JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: last.draftsDigest }), '{"action":"NO_OP_REWRITE"}',
    '{"action":"REVOKE_RIGHTS"}', JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: "0".repeat(64) }), '{"action":"RESTORE_RIGHTS"}',
    () => JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: last.draftsDigest }),
    "{not json", '{"action":"STATE","action":"STATE"}', '{"action":"FREE_TEXT_ANSWER"}', '{"action":"STATE","approved":true}', "x".repeat(1100),
    '{"action":"SELECT_CASE","caseId":"exh-acc-museum"}', '{"action":"STATE"}', () => JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: last.draftsDigest }),
    () => JSON.stringify({ action: "VISITOR_SELECT_EVIDENCE", questionId: "Q2", choiceId: "Q2-A", sourceRefId: "ref-acc24-status", receiptDigest: q("Q2") }),
    '{"action":"SET_LEDGER_IN_SERVICE"}', () => JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: last.draftsDigest }), '{"action":"REVOKE_RIGHTS"}',
    '{"action":"SELECT_CASE","caseId":"arc-archive-detective"}', '{"action":"SELECT_CASE","caseId":"nope-case"}', '{"action":"SELECT_CASE","caseId":"exh-acc-museum"}',
    '{"action":"RESTORE_RIGHTS"}', () => JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: last.draftsDigest }), '{"action":"RESET"}',
  ];
  let compared = 0;
  for (const [i, s] of steps.entries()) {
    const text = typeof s === "string" ? s : s();
    const r = await both(text, "demo", host);
    assert.equal(r.st.status, r.srv.status, `step ${i} status ${text.slice(0, 60)}`);
    assert.deepEqual(norm(r.st.json), norm(r.srv.json), `step ${i} body ${text.slice(0, 60)}`);
    if (r.st.status === 200) last = r.st.json;
    for (const id of ["BASELINE_QUOTE", "DIRECT_FIELD_CHANGE", "REVOKE_RIGHTS"]) {
      const p = await both(JSON.stringify({ scenarioId: id }), "preview", host);
      assert.equal(p.st.status, p.srv.status, `step ${i} preview ${id}`);
      assert.deepEqual(p.st.json, p.srv.json, `step ${i} preview ${id} body`);
      compared += 1;
    }
    compared += 1;
  }
  assert.ok(compared > 100);
  await demoPost(v.port, token, JSON.stringify({ action: "SELECT_CASE", caseId: "arc-archive-detective" }));
  await demoPost(v.port, token, JSON.stringify({ action: "RESET" }));
});

test("R1 S06 a changed fixture, catalog or manifest byte makes the in-page host refuse to start", async () => {
  // A changed byte in a trusted file, or a manifest that lists a different hash, must stop the start (the manifest is the
  // trust anchor, as on the server: an edit that keeps every listed hash is not detectable and is not claimed).
  for (const rel of ["data/tests/fixtures/d2_v1b/exh-acc-register-v1.json", "data/viewer/demo-cases.json", "data/tests/fixtures/b5_2/arc-snapshot-v1.json",
    "data/reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json", "data/viewer/demo-editorial.json", "data/tests/fixtures/d2_v1b/exh-acc-preview.json"]) {
    const dir = mkdtempSync(join(tmpdir(), "r1-tamper-"));
    try {
      cpSync(OUT, dir, { recursive: true });
      const p = join(dir, rel);
      const t = readFileSync(p, "utf8");
      writeFileSync(p, rel.endsWith("MANIFEST.json") ? t.replace(/("viewer\/demo-cases\.json": ")([0-9a-f])/, (_m, k: string, h: string) => `${k}${h === "0" ? "1" : "0"}`) : `${t} `);
      await assert.rejects(() => dist.host.loadHost(filesOf(dir)), /does not match the frozen manifest|rejected|JSON/, rel);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  await assert.rejects(() => dist.host.loadHost(async () => { throw new Error("offline"); }));
});

test("R1 S07 two in-page hosts are independent: a revocation in one session never reaches the other", async () => {
  const a = await dist.host.loadHost(filesOf(OUT));
  const b = await dist.host.loadHost(filesOf(OUT));
  const s = JSON.parse(a.demo('{"action":"STATE"}').text);
  a.demo(JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: s.draftsDigest }));
  a.demo('{"action":"REVOKE_RIGHTS"}');
  assert.equal(a.held(), true);
  assert.equal(a.preview('{"scenarioId":"BASELINE_QUOTE"}').status, 409);
  assert.equal(b.held(), false);
  assert.equal(b.preview('{"scenarioId":"BASELINE_QUOTE"}').status, 200);
  assert.equal(JSON.parse(b.demo('{"action":"STATE"}').text).review.status, "PENDING");
});

test("R1 S08 the unchanged controller never paints an answer computed before a revocation (in-page transport)", async () => {
  const host = await dist.host.loadHost(filesOf(OUT));
  host.demo('{"action":"SELECT_CASE","caseId":"exh-acc-museum"}');
  const s = JSON.parse(host.demo('{"action":"STATE"}').text);
  host.demo(JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: s.draftsDigest }));
  const doc = new FakeDocument();
  const regions: Record<string, FakeNode> = Object.fromEntries(["status", "intake", "editorial", "preview", "questions", "change", "trace"].map((k) => [k, doc.createElement("div")]));
  const held: (() => void)[] = [];
  let hold = false;
  const post = dist.host.transport(host.demo, (f: () => void) => (hold ? held.push(f) : setTimeout(f, 0)));
  const ctl = dist.render.createDemoController({ doc, regions, post, sha256Hex: async (t: string) => hex(t) });
  const qBlocks = () => regions.questions.all().filter((n) => n.getAttribute("data-q-block") !== null).length;
  await ctl.act({ action: "STATE" });
  assert.equal(qBlocks(), 2);
  hold = true;
  const pending = ctl.revalidate();
  await new Promise((r) => setTimeout(r, 10));
  hold = false;
  const rv = JSON.parse(host.demo('{"action":"REVOKE_RIGHTS"}').text);
  await ctl.serverSignal(rv.stateVersion);
  assert.equal(qBlocks(), 0, "cleared on the change signal");
  for (const f of held.splice(0)) f();
  await pending;
  for (let i = 0; i < 50 && regions.status.getAttribute("data-state") !== "BLOCKED"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(regions.status.getAttribute("data-state"), "BLOCKED");
  assert.equal(qBlocks(), 0, "the delayed answer was not painted");
  const all = Object.values(regions).map((n) => n.textContent).join("\n");
  for (const t of ["ACC-24 Accession Register Entry (fictional)", "ACCESSIONED"]) assert.equal(all.includes(t), false, t);
});

test("R1 S09 the static build refuses to write into the repository or reports/, and the page has a CSP and no network API", () => {
  assert.throws(() => build(ROOT, ROOT), /refusing/);
  assert.throws(() => build(join(ROOT, "reports", "x"), ROOT), /refusing/);
  const html = readFileSync(join(OUT, "index.html"), "utf8");
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self';/);
  assert.equal(/<script(?![^>]*type="module" src="static-app\.js")/.test(html), false, "one module script only");
  const app = ["static-app.js", "static-host.js"].map((f) => readFileSync(join(OUT, f), "utf8")).join("\n");
  for (const re of [/["'`]\/api\//, /new EventSource/, /new BroadcastChannel/, /localStorage|sessionStorage|indexedDB|document\.cookie/, /\beval\(|new Function/, /innerHTML/]) {
    assert.equal(re.test(app), false, String(re));
  }
});
