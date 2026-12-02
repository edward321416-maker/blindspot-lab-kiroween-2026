// D2-V0 renderer and controller (viewer/render.js) on a recording fake DOM: node-layer parts of S02, S03, S04, L01,
// L02 and L04. The same module runs in the real browser checks (tools/local-viewer/browser-qa.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildPreviewResponse } from "../../src/local-viewer/api.ts";
import { runScenario } from "../../src/local-viewer/scenarios.ts";
import { loadTrusted } from "../../tools/local-viewer/server.ts";
import { canonicalJson, createController, QUOTE_LABEL_KO, STATUS_TEXT } from "../../viewer/render.js";
import { expectOf } from "../helpers/d2_v0-http.ts";
import { FakeDocument, regions } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { ROOT } from "../helpers/fixtures.ts";

const trusted = loadTrusted();
const baseline = runScenario(trusted, "BASELINE_QUOTE");
const genuine = (id: string): Record<string, any> => JSON.parse(JSON.stringify(buildPreviewResponse(runScenario(trusted, id as never), baseline)));
const sha256Hex = async (t: string): Promise<string> => createHash("sha256").update(t, "utf8").digest("hex");
const redigest = (r: Record<string, any>): Record<string, any> => {
  const { responseDigest: _d, ...body } = r;
  return { ...r, responseDigest: createHash("sha256").update(canonicalJson(body), "utf8").digest("hex") };
};
const blocksIn = (n: FakeNode): FakeNode[] => n.all().filter((x) => x.getAttribute("data-b5-block") !== null);

/** A controller whose fetch answers from a queue of [scenarioId -> response] with optional manual release.
 *  With ignoreAbort the fake fetch resolves even after abort(), like a response that was already on its way. */
function harness(ignoreAbort = false) {
  const doc = new FakeDocument();
  const reg = regions(doc);
  const pending: { id: string; release: () => void }[] = [];
  const answers = new Map<string, Record<string, any>>();
  let manual = false;
  const settled: string[] = [];
  const fetchPreview = (id: string, signal: AbortSignal) => new Promise<{ status: number; json: unknown }>((ok, fail) => {
    const go = () => (signal.aborted && !ignoreAbort ? fail(new Error("aborted")) : ok({ status: 200, json: answers.get(id) ?? genuine(id) }));
    if (manual) pending.push({ id, release: go });
    else queueMicrotask(go);
  });
  const ctl = createController({ doc, regions: reg, fetchPreview, sha256Hex, onSettled: (s: string) => settled.push(s) });
  return { doc, reg, ctl, answers, pending, settled, hold: () => { manual = true; } };
}

test("D2-V0 T01/T02 renderer: 11 B5.2 blocks with 4 Korean quote labels for BASELINE, none for held states", async () => {
  const h = harness();
  await h.ctl.select("BASELINE_QUOTE");
  assert.equal(blocksIn(h.reg.preview).length, expectOf("T01").browserRenderedBlocks);
  assert.equal(h.reg.preview.all().filter((n) => n.textContent === QUOTE_LABEL_KO && n.children.length === 0).length, expectOf("T01").browserQuoteLabels);
  assert.equal(h.reg.status.textContent, STATUS_TEXT.DEMO_PREVIEW);
  for (const id of ["WITH_UNREVIEWED_QUESTIONS", "DIRECT_FIELD_CHANGE", "UNREFERENCED_FIELD_CHANGE", "REVOKE_RIGHTS", "RESTORE_RIGHTS"]) {
    await h.ctl.select(id);
    assert.equal(blocksIn(h.reg.preview).length, 0, id);
  }
});

test("D2-V0 S02 unknown kind, extra display field or non-string display value is rejected before insertion", async () => {
  const e = expectOf("S02");
  const tampers: Record<string, (r: Record<string, any>) => void> = {
    UNKNOWN_BLOCK_KIND: (r) => { r.blocks[0].kind = "html-panel"; },
    EXTRA_DISPLAY_FIELD: (r) => { r.blocks[5].display.note = "Same harbour line"; },
    NON_STRING_DISPLAY: (r) => { r.blocks[2].display.text = 7; },
  };
  assert.deepEqual(Object.keys(tampers), e.tamper);
  for (const [name, f] of Object.entries(tampers)) {
    const h = harness();
    const r = genuine("BASELINE_QUOTE");
    f(r);
    h.answers.set("BASELINE_QUOTE", redigest(r));
    await h.ctl.select("BASELINE_QUOTE");
    assert.equal(blocksIn(h.reg.preview).length, e.renderedBlocks, name);
    assert.equal(h.reg.status.getAttribute("data-state"), e.clientState, name);
  }
});

test("D2-V0 S03/S04 markup or URL in a display string is refused; client code has no markup sinks", async () => {
  const s3 = expectOf("S03");
  const s4 = expectOf("S04");
  for (const payload of [s3.payload as string, s4.tamperDisplayUrl as string]) {
    const h = harness();
    const r = genuine("BASELINE_QUOTE");
    r.blocks[5].display.quote = payload;
    h.answers.set("BASELINE_QUOTE", redigest(r));
    await h.ctl.select("BASELINE_QUOTE");
    assert.equal(blocksIn(h.reg.preview).length, 0, payload);
    assert.equal(h.reg.status.getAttribute("data-state"), "CLIENT_REJECTED", payload);
    for (const tag of [...(s3.noElementsCreated as string[]), ...(s4.noMediaElements as string[])]) assert.equal(h.doc.created.includes(tag), false, tag);
    assert.equal((globalThis as Record<string, unknown>)[s3.globalUnset as string], undefined);
  }
  for (const f of ["viewer/app.js", "viewer/render.js"]) {
    const t = readFileSync(join(ROOT, f), "utf8");
    for (const api of s3.forbiddenClientApis as string[]) assert.equal(t.includes(api), false, `${f} uses ${api}`);
  }
  const shell = readFileSync(join(ROOT, "viewer/index.html"), "utf8");
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>|\son[a-z]+\s*=|javascript:|style=/i.test(shell), false, "inline script, handler or style in the shell");
});

test("D2-V0 L01 a slow earlier response never repaints after a newer BLOCKED result", async () => {
  const e = expectOf("L01");
  // Aborting fetch; a late response that still arrives after abort(); and a late response that is invalid, which must
  // not overwrite the newer status either.
  for (const [ignoreAbort, staleAnswer] of [[false, undefined], [true, undefined], [true, {}]] as const) {
    const h = harness(ignoreAbort);
    if (staleAnswer !== undefined) h.answers.set(e.first as string, staleAnswer);
    h.hold();
    const first = h.ctl.select(e.first as string);
    const second = h.ctl.select(e.second as string);
    // Release the newer request first, then the older one.
    h.pending[1].release();
    await second;
    h.pending[0].release();
    await first;
    assert.equal(h.reg.status.getAttribute("data-state"), e.finalKind, `ignoreAbort=${ignoreAbort}`);
    assert.equal(blocksIn(h.reg.preview).length, e.finalRenderedBlocks, `ignoreAbort=${ignoreAbort}`);
  }
});

test("D2-V0 L02 previous blocks are removed synchronously, before the new request resolves", async () => {
  const e = expectOf("L02");
  const h = harness();
  await h.ctl.select(e.from as string);
  assert.equal(blocksIn(h.reg.preview).length, 11);
  h.hold();
  const p = h.ctl.select(e.to as string);
  assert.equal(blocksIn(h.reg.preview).length, e.renderedBlocksWhilePending);
  assert.equal(h.reg.status.getAttribute("data-state"), e.statusWhilePending);
  for (const k of ["queue", "intake", "evidence"]) assert.equal(h.reg[k].children.length, 0, k);
  h.pending[0].release();
  await p;
  assert.equal(h.reg.status.getAttribute("data-state"), "BLOCKED");
});

test("D2-V0 L04 client refuses a tampered response digest or API version", async () => {
  const e = expectOf("L04");
  const tampers: Record<string, (r: Record<string, any>) => Record<string, any>> = {
    RESPONSE_DIGEST: (r) => ({ ...r, responseDigest: "0".repeat(64) }),
    API_VERSION: (r) => redigest({ ...r, apiVersion: "d2-v0-0" }),
  };
  assert.deepEqual(Object.keys(tampers), e.clientTampers);
  for (const [name, f] of Object.entries(tampers)) {
    const h = harness();
    h.answers.set("BASELINE_QUOTE", f(genuine("BASELINE_QUOTE")));
    await h.ctl.select("BASELINE_QUOTE");
    assert.equal(blocksIn(h.reg.preview).length, e.renderedBlocks, name);
    assert.equal(h.reg.status.getAttribute("data-state"), e.clientState, name);
  }
});
