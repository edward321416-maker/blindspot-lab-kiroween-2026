// DEV1 G1 patch A (ADR-0010), F2: fake-DOM tabs share one in-process backend over the real pure demo module.
// Cross-tab invalidation clears at once, foreground revalidation asks again, an answer computed before a change this tab
// already knows about is never painted, and anything unconfirmed fails closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { demoAction, demoView, evaluateDemo, initialDemoState, loadDemoTrusted } from "../../src/demo-editorial/demo.ts";
import type { DemoState } from "../../src/demo-editorial/demo.ts";
import { loadTrusted } from "../../tools/local-viewer/server.ts";
import { canonicalJson } from "../../viewer/render.js";
import { createDemoController } from "../../viewer/demo-render.js";
import { FakeDocument } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { readJson } from "../helpers/fixtures.ts";

const t = loadDemoTrusted(loadTrusted(), structuredClone(readJson("viewer/demo-editorial.json") as Record<string, unknown>));
const LEDGER_TEXT = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service."];
const sha256Hex = async (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const count = (n: FakeNode, attr: string) => n.all().filter((x) => x.getAttribute(attr) !== null).length;
const tick = () => new Promise<void>((ok) => setTimeout(ok, 0));
const redigest = (v: Record<string, any>) => {
  const { responseDigest: _d, ...b } = v;
  return { ...v, responseDigest: createHash("sha256").update(canonicalJson(b), "utf8").digest("hex") };
};

/** One shared server state; every tab is a controller on its own fake DOM, with its own hold queue and announcements. */
function world() {
  let state: DemoState = initialDemoState();
  let down = false;
  function tab() {
    const doc = new FakeDocument();
    const regions: Record<string, FakeNode> = Object.fromEntries(["status", "intake", "editorial", "preview", "questions", "change", "trace"].map((k) => [k, doc.createElement("div")]));
    const queue: (() => void)[] = [];
    const announced: (number | null)[] = [];
    const painted: number[] = [];
    let hold = false;
    let posts = 0;
    let tamper: ((v: Record<string, any>) => Record<string, any>) | null = null;
    const post = (req: Record<string, unknown>) => new Promise<{ status: number; json: unknown }>((ok, fail) => {
      posts += 1;
      if (down) {
        fail(new Error("connection refused"));
        return;
      }
      const r = demoAction(t, state, req);
      state = r.state;
      let json: any = r.status === 200 ? JSON.parse(JSON.stringify(demoView(t, state, r.ack))) : { error: r.error };
      if (tamper !== null && r.status === 200) json = tamper(json);
      const go = () => ok({ status: r.status, json });
      if (hold) queue.push(go);
      else queueMicrotask(go);
    });
    // Record how many question or quote blocks each repaint of the two content regions inserts.
    for (const [k, attr] of [["questions", "data-q-block"], ["preview", "data-b5-block"]]) {
      const region = regions[k];
      const replace = region.replaceChildren.bind(region);
      region.replaceChildren = (...nodes: FakeNode[]) => {
        replace(...nodes);
        painted.push(nodes.reduce((n, x) => n + count(x, attr), 0));
      };
    }
    const ctl = createDemoController({ doc, regions, post, sha256Hex, announce: (x: number | null) => announced.push(x) });
    return {
      regions, ctl, queue, announced, painted,
      text: () => Object.values(regions).map((r) => r.textContent).join("\n"),
      shows: () => count(regions.questions, "data-q-block") + count(regions.preview, "data-b5-block"),
      status: () => regions.status.getAttribute("data-state"),
      posts: () => posts,
      setHold: (h: boolean) => { hold = h; },
      setTamper: (f: typeof tamper) => { tamper = f; },
    };
  }
  return {
    tab,
    state: () => state,
    /** A change made by another client (no tab announces it). */
    external: (action: string) => { state = demoAction(t, state, { action }).state; },
    setDown: (d: boolean) => { down = d; },
  };
}
type Tab = ReturnType<ReturnType<typeof world>["tab"]>;
async function reviewedPair(): Promise<{ w: ReturnType<typeof world>; A: Tab; B: Tab }> {
  const w = world();
  const A = w.tab();
  const B = w.tab();
  await A.ctl.act({ action: "STATE" });
  await A.ctl.act({ action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, w.state()).draftsDigest });
  await B.ctl.act({ action: "STATE" });
  assert.equal(count(B.regions.questions, "data-q-block"), 2);
  assert.equal(count(B.regions.preview, "data-b5-block"), 11);
  assert.ok(B.text().includes(LEDGER_TEXT[1]));
  return { w, A, B };
}
const noLedger = (x: Tab, where: string) => {
  for (const s of LEDGER_TEXT) assert.equal(x.text().includes(s), false, `${where}: ${s}`);
};

test("G1 F2 another tab's revocation clears this tab at once, before any request resolves, and the next answer is BLOCKED", async () => {
  const { w, A, B } = await reviewedPair();
  await A.ctl.act({ action: "REVOKE_RIGHTS" });
  const v = A.announced.at(-1);
  assert.equal(v, w.state().stateVersion, "the revoking tab announces the version it accepted");
  B.setHold(true);
  const p = B.ctl.invalidate(v);
  assert.equal(B.shows(), 0, "cleared synchronously");
  noLedger(B, "while pending");
  assert.equal(B.status(), "INVALIDATED");
  assert.equal(B.queue.length, 1, "one background STATE");
  B.queue.shift()?.();
  await p;
  assert.equal(B.status(), "BLOCKED");
  assert.equal(B.shows(), 0);
  noLedger(B, "after revalidation");
});

test("G1 F2 an answer computed before a change announced by another tab is never painted (R08)", async () => {
  const { A, B } = await reviewedPair();
  B.setHold(true);
  const late = B.ctl.revalidate();
  assert.equal(B.queue.length, 1, "a background STATE is in transit with the pre-revocation state");
  assert.equal(B.shows(), 13, "a background check does not clear first");
  await A.ctl.act({ action: "REVOKE_RIGHTS" });
  const mark = B.painted.length;
  const inv = B.ctl.invalidate(A.announced.at(-1));
  assert.equal(B.shows(), 0, "cleared at once");
  assert.equal(B.queue.length, 1, "no second request while one is pending");
  B.setHold(false);
  B.queue.shift()?.();
  await late;
  await inv;
  assert.equal(B.status(), "BLOCKED");
  assert.deepEqual(B.painted.slice(mark).filter((n) => n > 0), [], "no repaint ever showed a question or a quote again");
  noLedger(B, "final");
});

test("G1 F2 a delayed user STATE answered before the revocation is rejected as stale once another tab announced it", async () => {
  const { A, B } = await reviewedPair();
  B.setHold(true);
  const own = B.ctl.act({ action: "STATE" });
  assert.equal(B.shows(), 0, "a user action clears first");
  await A.ctl.act({ action: "REVOKE_RIGHTS" });
  const mark = B.painted.length;
  void B.ctl.invalidate(A.announced.at(-1));
  B.setHold(false);
  B.queue.shift()?.();
  await own;
  await tick();
  assert.equal(B.status(), "BLOCKED");
  assert.deepEqual(B.painted.slice(mark).filter((n) => n > 0), []);
  noLedger(B, "final");
});

test("G1 F2 returning to the foreground asks again: an unchanged state is not repainted, an external revocation is hidden", async () => {
  const { w, B } = await reviewedPair();
  const before = B.regions.questions.children[0];
  const posts = B.posts();
  await B.ctl.revalidate();
  assert.equal(B.posts(), posts + 1, "one background STATE");
  assert.equal(B.regions.questions.children[0], before, "unchanged state: the same nodes stay");
  w.external("REVOKE_RIGHTS");
  assert.equal(B.shows(), 13, "nothing told this tab about the external change yet");
  await B.ctl.revalidate();
  assert.equal(B.shows(), 0);
  assert.equal(B.status(), "BLOCKED");
  noLedger(B, "after foreground check");
});

test("G1 F2 fails closed: an unreachable server or an unconfirmed change in another tab leaves nothing on screen", async () => {
  const { w, B } = await reviewedPair();
  w.setDown(true);
  await B.ctl.revalidate();
  assert.equal(B.shows(), 0);
  assert.equal(B.status(), "ERROR");
  noLedger(B, "server down");
  w.setDown(false);
  await B.ctl.act({ action: "STATE" });
  assert.equal(B.shows(), 13);
  B.setHold(true);
  const p = B.ctl.invalidate(null);
  assert.equal(B.shows(), 0, "an unconfirmed peer change clears at once");
  assert.equal(B.status(), "INVALIDATED");
  B.setHold(false);
  B.queue.shift()?.();
  await p;
  assert.equal(B.shows(), 13, "the server state did not change, so the questions come back");
});

test("G1 F2 a tab announces every accepted version, and null when the outcome of its own change is unconfirmed", async () => {
  const w = world();
  const A = w.tab();
  await A.ctl.act({ action: "STATE" });
  await A.ctl.act({ action: "REVOKE_RIGHTS" });
  assert.deepEqual(A.announced, [0, 1]);
  A.setTamper((v) => redigest({ ...v, publishable: true }));
  await A.ctl.act({ action: "RESTORE_RIGHTS" });
  assert.equal(A.status(), "CLIENT_REJECTED");
  assert.deepEqual(A.announced, [0, 1, null], "rejected answer to a change");
  A.setTamper(null);
  w.setDown(true);
  await A.ctl.act({ action: "STATE" });
  assert.deepEqual(A.announced, [0, 1, null], "a failed STATE changes nothing on the server");
  await A.ctl.act({ action: "RESET" });
  assert.deepEqual(A.announced, [0, 1, null, null], "a failed change is unconfirmed");
});

test("G1 F2 malformed or older announcements are ignored: no clearing, no request, no repaint", async () => {
  const { w, B } = await reviewedPair();
  const known = w.state().stateVersion;
  const node = B.regions.questions.children[0];
  const posts = B.posts();
  for (const bad of [-1, 1.5, Number.NaN, "9", known, known - 1, Number.MAX_SAFE_INTEGER + 1]) {
    await B.ctl.invalidate(bad as number);
    assert.equal(B.shows(), 13, `ignored ${String(bad)}`);
    assert.equal(B.posts(), posts, `no request for ${String(bad)}`);
    assert.equal(B.regions.questions.children[0], node, `no repaint for ${String(bad)}`);
  }
});

test("G1 F2 a background check never posts while a user action is pending; it runs once the action has settled", async () => {
  const { B } = await reviewedPair();
  B.setHold(true);
  const p = B.ctl.act({ action: "NO_OP_REWRITE" });
  assert.equal(B.queue.length, 1);
  void B.ctl.revalidate();
  void B.ctl.invalidate(null);
  assert.equal(B.queue.length, 1, "no extra request while the action is pending");
  B.queue.shift()?.();
  for (let i = 0; i < 20 && B.queue.length === 0; i++) await tick();
  assert.equal(B.queue.length, 1, "one deferred STATE after the action settled");
  B.queue.shift()?.();
  await p;
  assert.equal(count(B.regions.questions, "data-q-block"), 2);
});
