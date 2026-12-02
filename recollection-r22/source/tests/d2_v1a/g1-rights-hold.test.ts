// DEV1 G1 patch A (ADR-0010), F1: one rights authority for every output path of the local server. While the /demo state
// holds a revocation (rights revoked, or restored but not yet re-reviewed), GET / and POST /api/preview are withheld with
// no source content, and /demo carries no source content either. F4 neutral labels and the F5 DEMO_ONLY notice on /demo.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { SCENARIO_IDS } from "../../src/local-viewer/scenarios.ts";
import { CSP, startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { preview, raw, tokenOf } from "../helpers/d2_v0-http.ts";
import type { Reply } from "../helpers/d2_v0-http.ts";
import { demoPost } from "../helpers/d2_v1a-steps.ts";

/** ARC-02 record content (title and the two summary sentences) and the two values its status field can take. */
const LEDGER_TEXT = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service."];
const LEDGER_VALUES = ["NOT_RECORDED", "IN_SERVICE"];
const visibleText = (html: string): string => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<[^>]*>/g, " ");

let v: Viewer;
let token: string;
before(async () => {
  v = await startViewer();
  token = await tokenOf(v.port);
});
after(async () => {
  await v.close();
});

const page = (path: string): Promise<Reply> => raw(v.port, { path, headers: { Host: `127.0.0.1:${v.port}` } });
const scenario = (id: string): Promise<Reply> => preview(v.port, token, JSON.stringify({ scenarioId: id }));
async function demo(action: string, extra: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const r = await demoPost(v.port, token, JSON.stringify({ action, ...extra }));
  assert.equal(r.status, 200, `${action} ${r.text}`);
  return r.json as Record<string, any>;
}
async function review(): Promise<void> {
  const s = await demo("STATE");
  await demo("DEMO_MARK_REVIEWED", { draftsDigest: s.draftsDigest });
}
function noLedger(where: string, text: string, values = false): void {
  for (const s of values ? [...LEDGER_TEXT, ...LEDGER_VALUES] : LEDGER_TEXT) assert.equal(text.includes(s), false, `${where} contains ${s}`);
}

test("G1 F1 a /demo revocation withholds every D2-V0 preview scenario until a fresh demo review", async () => {
  await demo("RESET");
  for (const id of SCENARIO_IDS) assert.equal((await scenario(id)).status, 200, id);
  await demo("REVOKE_RIGHTS");
  for (const id of SCENARIO_IDS) {
    const r = await scenario(id);
    assert.equal(r.status, 409, id);
    assert.deepEqual(Object.keys(r.json as object).sort(), ["apiVersion", "error"], id);
    assert.equal((r.json as { error: string }).error, "RIGHTS_WITHHELD", id);
    assert.equal(r.headers["content-security-policy"], CSP, id);
    assert.equal(r.headers["cache-control"], "no-store", id);
    noLedger(id, r.text, true);
  }
  await demo("RESTORE_RIGHTS");
  assert.equal((await scenario("BASELINE_QUOTE")).status, 409, "restored but not re-reviewed");
  await review();
  const back = await scenario("BASELINE_QUOTE");
  assert.equal(back.status, 200);
  assert.ok(back.text.includes(LEDGER_TEXT[1]), "the quote returns only after a fresh demo review");
  await demo("RESET");
});

test("G1 F1 GET / serves a withheld page with no script, no token and no source text while rights are held", async () => {
  await demo("RESET");
  const open = await page("/");
  assert.equal(open.status, 200);
  assert.ok(open.text.includes('<script type="module" src="/assets/app.js"></script>'));
  await demo("REVOKE_RIGHTS");
  const held = await page("/");
  assert.equal(held.status, 409);
  assert.match(String(held.headers["content-type"]), /^text\/html; charset=utf-8$/);
  assert.equal(held.headers["content-security-policy"], CSP);
  assert.equal(held.headers["cache-control"], "no-store");
  assert.equal(/<script|\son[a-z]+\s*=|javascript:|style=|https?:\/\//i.test(held.text), false, "no script, handler, inline style or URL");
  assert.equal(held.text.includes("d2-csrf"), false, "no token on the withheld page");
  assert.ok(held.text.includes('data-state="RIGHTS_WITHHELD"'));
  assert.ok(held.text.includes('href="/demo"'));
  assert.ok(held.text.includes("DEMO_ONLY"));
  noLedger("GET / while revoked", held.text, true);
  await demo("RESTORE_RIGHTS");
  assert.equal((await page("/")).status, 409, "restored but not re-reviewed");
  await review();
  assert.equal((await page("/")).status, 200);
  await demo("RESET");
});

test("G1 F1 /demo stays reachable and carries no source content while revoked, for every demo action", async () => {
  await demo("RESET");
  await demo("SET_LEDGER_IN_SERVICE");
  await review();
  await demo("REVOKE_RIGHTS");
  const shell = await page("/demo");
  assert.equal(shell.status, 200, "the demo page stays reachable so rights can be restored");
  noLedger("/demo visible text", visibleText(shell.text), true);
  for (const action of ["STATE", "NO_OP_REWRITE", "SET_LEDGER_NOT_RECORDED", "SET_LEDGER_IN_SERVICE", "REVOKE_RIGHTS"]) {
    const r = await demoPost(v.port, token, JSON.stringify({ action }));
    assert.equal(r.status, 200, action);
    noLedger(`${action} response`, r.text, true);
    const j = r.json as Record<string, any>;
    assert.equal(j.b5.blocks.length, 0, action);
    assert.equal(j.questions.length, 0, action);
    assert.equal(j.drafts.length, 0, action);
    assert.equal(j.draftsDigest, null, action);
  }
  const refused = await demoPost(v.port, token, JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: "0".repeat(64) }));
  assert.equal(refused.status, 409);
  noLedger("review while revoked", refused.text, true);
  await demo("RESET");
});

test("G1 F1 the rights hold changes nothing else: health, assets and the demo API keep their answers", async () => {
  await demo("RESET");
  await demo("REVOKE_RIGHTS");
  assert.equal((await page("/healthz")).status, 200);
  for (const a of ["/assets/app.js", "/assets/render.js", "/assets/style.css", "/assets/demo-app.js", "/assets/demo-render.js", "/assets/demo.css"]) {
    assert.equal((await page(a)).status, 200, a);
  }
  assert.equal((await preview(v.port, token, "{}")).status, 400, "a malformed request is still a 400");
  assert.equal((await scenario("BASELINE_QUOTE")).status, 409);
  await demo("RESET");
  assert.equal((await scenario("BASELINE_QUOTE")).status, 200, "RESET ends the hold");
});

test("G1 F4 F5 the /demo change controls use neutral labels and the rights buttons are marked DEMO_ONLY", async () => {
  const shell = (await page("/demo")).text;
  const labelOf = (key: string): string => {
    const m = new RegExp(`data-focus-key="${key}">([^<]*)</button>`).exec(shell);
    assert.ok(m !== null, key);
    return m[1];
  };
  for (const key of ["act-SET_LEDGER_IN_SERVICE", "act-SET_LEDGER_NOT_RECORDED"]) {
    const label = labelOf(key);
    for (const s of [...LEDGER_VALUES, "serviceStatus"]) assert.equal(label.includes(s), false, `${key}: ${label}`);
  }
  const text = visibleText(shell);
  assert.ok(text.includes("DEMO_ONLY"), "DEMO_ONLY notice");
  assert.ok(text.includes("실제 권리 결정이 아닙니다"), "not a real rights decision");
});
