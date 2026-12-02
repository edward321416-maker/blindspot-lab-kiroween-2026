// D2-V1A client controller (viewer/demo-render.js) on the recording fake DOM, backed in-process by the real pure demo
// module: R05 synchronous clearing, R06 late responses, U04 injection refusal, Q06 tampered views.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { demoAction, demoView, evaluateDemo, initialDemoState, loadDemoTrusted } from "../../src/demo-editorial/demo.ts";
import type { DemoState } from "../../src/demo-editorial/demo.ts";
import { loadTrusted } from "../../tools/local-viewer/server.ts";
import { canonicalJson } from "../../viewer/render.js";
import { createDemoController } from "../../viewer/demo-render.js";
import { FakeDocument } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { readJson, ROOT } from "../helpers/fixtures.ts";
import { caseOf } from "../helpers/d2_v1a-steps.ts";

const t = loadDemoTrusted(loadTrusted(), readJson("viewer/demo-editorial.json") as Record<string, unknown>);
const sha256Hex = async (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const redigest = (v: Record<string, any>) => {
  const { responseDigest: _d, ...b } = v;
  return { ...v, responseDigest: createHash("sha256").update(canonicalJson(b), "utf8").digest("hex") };
};
const count = (n: FakeNode, attr: string) => n.all().filter((x) => x.getAttribute(attr) !== null).length;

/** In-process backend over the pure module; `hold` queues responses for manual release; `tamper` rewrites views. */
function harness() {
  const doc = new FakeDocument();
  const regions: Record<string, FakeNode> = Object.fromEntries(["status", "intake", "editorial", "preview", "questions", "change", "trace"].map((k) => [k, doc.createElement("div")]));
  let state: DemoState = initialDemoState();
  const queue: (() => void)[] = [];
  let hold = false;
  let tamper: ((v: Record<string, any>) => Record<string, any>) | null = null;
  const post = (req: Record<string, unknown>, signal: AbortSignal) => new Promise<{ status: number; json: unknown }>((ok) => {
    const r = demoAction(t, state, req);
    state = r.state;
    let json: any = r.status === 200 ? JSON.parse(JSON.stringify(demoView(t, state, r.ack))) : { error: r.error };
    if (tamper !== null && r.status === 200) json = tamper(json);
    const go = () => ok({ status: r.status, json });
    void signal;
    if (hold) queue.push(go);
    else queueMicrotask(go);
  });
  const ctl = createDemoController({ doc, regions, post, sha256Hex });
  return { doc, regions, ctl, queue, setHold: (h: boolean) => { hold = h; }, setTamper: (f: typeof tamper) => { tamper = f; }, state: () => state };
}
async function reviewedHarness() {
  const h = harness();
  await h.ctl.act({ action: "STATE" });
  await h.ctl.act({ action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, h.state()).draftsDigest });
  assert.equal(count(h.regions.questions, "data-q-block"), 2);
  assert.equal(count(h.regions.preview, "data-b5-block"), 11);
  return h;
}

test("D2-V1A R05 questions and quotes are cleared synchronously before a pending change", async () => {
  const c = caseOf("R05").client as Record<string, any>;
  const h = await reviewedHarness();
  h.setHold(true);
  const p = h.ctl.act({ action: c.action });
  assert.equal(count(h.regions.questions, "data-q-block"), c.questionBlocksWhilePending);
  assert.equal(count(h.regions.preview, "data-b5-block"), c.previewBlocksWhilePending);
  assert.equal(h.regions.status.getAttribute("data-state"), c.statusWhilePending);
  h.queue.shift()?.();
  await p;
  assert.equal(count(h.regions.questions, "data-q-block"), 0);
});

test("D2-V1A R06 a delayed earlier response cannot repaint questions over a newer blocked state", async () => {
  const c = caseOf("R06").client as Record<string, any>;
  const h = await reviewedHarness();
  h.setHold(true);
  const first = h.ctl.act({ action: c.first });
  const second = h.ctl.act({ action: c.second });
  h.queue[1]();
  await second;
  h.queue[0]();
  await first;
  assert.equal(count(h.regions.questions, "data-q-block"), c.finalQuestionBlocks);
  assert.equal(count(h.regions.preview, "data-b5-block"), c.finalPreviewBlocks);
  assert.equal(h.regions.status.getAttribute("data-state"), c.finalStatus);
});

test("D2-V1A U04/Q06 injected markup, controls, URLs, unknown ids and unknown view kinds are refused before insertion", async () => {
  const tampers: Record<string, (v: Record<string, any>) => Record<string, any>> = {
    HTML_IN_QUESTION: (v) => { v.questions[0].trustedEditorialText = "<img src=x onerror=\"window.__v1apwned=1\">"; return redigest(v); },
    BIDI_IN_OPTION: (v) => { v.questions[1].options[0].text = "원문 기록\u202e NOT_RECORDED"; return redigest(v); },
    URL_IN_LABEL: (v) => { v.questions[0].sourceRefs[0].label = "https://example.invalid/arc-01.png"; return redigest(v); },
    UNKNOWN_CHOICE_ID: (v) => { v.questions[0].options[0].choiceId = "Q1-Z"; return redigest(v); },
    UNKNOWN_VIEW_KIND: (v) => { v.questions[0].kind = "MODEL_QUESTION"; return redigest(v); },
    EXTRA_VIEW_FIELD: (v) => { v.questions[0].feedback = "정답입니다"; return redigest(v); },
  };
  const u04 = caseOf("U04").browser as Record<string, any>;
  const q06 = caseOf("Q06").browser as Record<string, any>;
  assert.deepEqual([...u04.tampers, ...q06.tamperViewKinds], Object.keys(tampers));
  for (const [name, f] of Object.entries(tampers)) {
    const h = harness();
    await h.ctl.act({ action: "STATE" });
    h.setTamper(f);
    await h.ctl.act({ action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, h.state()).draftsDigest });
    assert.equal(count(h.regions.questions, "data-q-block"), 0, name);
    assert.equal(h.regions.status.getAttribute("data-state"), u04.clientState, name);
    for (const tag of u04.noElementsCreated as string[]) assert.equal(h.doc.created.includes(tag), false, `${name} ${tag}`);
  }
  for (const f of ["viewer/demo-app.js", "viewer/demo-render.js"]) {
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const api of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "import(", "localStorage", "sessionStorage", "indexedDB", "serviceWorker", "document.cookie", "srcdoc"]) {
      assert.equal(src.includes(api), false, `${f} uses ${api}`);
    }
  }
  const shell = readFileSync(join(ROOT, "viewer/demo.html"), "utf8");
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>|\son[a-z]+\s*=|javascript:|style=|https?:\/\//i.test(shell), false);
});
