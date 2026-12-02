// DEV1 B09 (ADR-0011): the browser side of server-sent invalidation, on fake-DOM tabs over the real pure demo module and on
// a fake EventSource. A server message can clear a page and make it ask again; it never fills a page. Only a validated
// answer that is not older than the newest known version is painted. A broken or unreadable stream leaves the page empty.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { demoAction, demoView, evaluateDemo, initialDemoState, loadDemoTrusted } from "../../src/demo-editorial/demo.ts";
import type { DemoState } from "../../src/demo-editorial/demo.ts";
import { loadTrusted, REPO_ROOT } from "../../tools/local-viewer/server.ts";
import { createDemoController } from "../../viewer/demo-render.js";
import { followServer, STREAM_KIND } from "../../viewer/live.js";
import { FakeDocument } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { readJson } from "../helpers/fixtures.ts";

const t = loadDemoTrusted(loadTrusted(), structuredClone(readJson("viewer/demo-editorial.json") as Record<string, unknown>));
const LEDGER_TEXT = ["ARC-02 Harbour Works Ledger (fictional)", "A fictional ledger page that lists harbour expenses.", "It records no tram service."];
const sha256Hex = async (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const count = (n: FakeNode, attr: string) => n.all().filter((x) => x.getAttribute(attr) !== null).length;
const tick = () => new Promise<void>((ok) => setTimeout(ok, 0));
const settle = async () => {
  for (let i = 0; i < 30; i++) await tick();
};

/** One shared server state. A tab's request is processed when it is sent; its answer can be held and delivered later. */
function world() {
  let state: DemoState = initialDemoState();
  const external = (req: Record<string, unknown>): number => {
    const r = demoAction(t, state, req);
    assert.equal(r.status, 200, JSON.stringify(req));
    state = r.state;
    return state.stateVersion;
  };
  function tab() {
    const doc = new FakeDocument();
    const regions: Record<string, FakeNode> = Object.fromEntries(["status", "intake", "editorial", "preview", "questions", "change", "trace"].map((k) => [k, doc.createElement("div")]));
    const queue: (() => void)[] = [];
    let hold = false;
    let posts = 0;
    const post = (req: Record<string, unknown>) => new Promise<{ status: number; json: unknown }>((ok) => {
      posts += 1;
      const r = demoAction(t, state, req);
      state = r.state;
      const json = r.status === 200 ? JSON.parse(JSON.stringify(demoView(t, state, r.ack))) : { error: r.error };
      const go = () => ok({ status: r.status, json });
      if (hold) queue.push(go);
      else queueMicrotask(go);
    });
    const settled: string[] = [];
    const ctl = createDemoController({ doc, regions, post, sha256Hex, onSettled: (s: string) => settled.push(s) });
    return {
      ctl, regions, settled,
      shows: () => count(regions.questions, "data-q-block") + count(regions.preview, "data-b5-block"),
      ledger: () => LEDGER_TEXT.some((x) => Object.values(regions).some((r) => r.textContent.includes(x))),
      status: () => regions.status.getAttribute("data-state"),
      posts: () => posts,
      hold: (h: boolean) => { hold = h; },
      release: () => { for (const go of queue.splice(0)) go(); },
    };
  }
  const review = () => external({ action: "DEMO_MARK_REVIEWED", draftsDigest: evaluateDemo(t, state).draftsDigest });
  return { tab, external, review, version: () => state.stateVersion };
}

async function reviewedTab() {
  const w = world();
  w.review();
  const A = w.tab();
  await A.ctl.act({ action: "STATE" });
  await settle();
  assert.equal(A.status(), "CURRENT");
  assert.equal(A.shows(), 13);
  return { w, A };
}

test("B09 a newer server version clears the screen at once, before any request resolves; only the server's answer fills it", async () => {
  const { w, A } = await reviewedTab();
  const v = w.external({ action: "REVOKE_RIGHTS" });
  A.hold(true);
  const before = A.posts();
  void A.ctl.serverSignal(v);
  assert.equal(A.shows(), 0, "cleared synchronously");
  assert.equal(A.ledger(), false);
  assert.equal(A.status(), "INVALIDATED");
  assert.equal(A.posts(), before + 1, "asked the server again");
  A.release();
  await settle();
  assert.equal(A.status(), "BLOCKED");
  assert.equal(A.shows(), 0);
  // Restoring rights alone: the signal makes the tab ask, and the server keeps the questions withheld.
  const r = w.external({ action: "RESTORE_RIGHTS" });
  A.hold(false);
  await A.ctl.serverSignal(r);
  await settle();
  assert.equal(A.shows(), 0);
  assert.notEqual(A.status(), "CURRENT");
  // A fresh review elsewhere: the questions come back only through the tab's own validated answer.
  const fresh = w.review();
  await A.ctl.serverSignal(fresh);
  await settle();
  assert.equal(A.status(), "CURRENT");
  assert.equal(A.shows(), 13);
});

test("B09 the same version is ignored, an older one clears and asks again, and during a first load it only raises the fence", async () => {
  const { w, A } = await reviewedTab();
  const posts = A.posts();
  await A.ctl.serverSignal(w.version());
  await settle();
  assert.equal(A.posts(), posts, "the version this tab already shows: nothing to do");
  assert.equal(A.shows(), 13);
  void A.ctl.serverSignal(w.version() - 1);
  assert.equal(A.shows(), 0, "an older version can only come from another server run: start over");
  await settle();
  assert.equal(A.status(), "CURRENT");
  // First load still pending (nothing shown yet): a newer version raises the fence without an extra request.
  const B = w.tab();
  B.hold(true);
  void B.ctl.act({ action: "STATE" });
  const sent = B.posts();
  const v = w.external({ action: "NO_OP_REWRITE" });
  await B.ctl.serverSignal(v);
  assert.equal(B.posts(), sent);
  B.release();
  await settle();
  assert.equal(B.shows(), 0, "the first answer is older than the announced version and is never painted");
  B.hold(false);
  B.release();
  await settle();
  assert.equal(B.status(), "CURRENT");
  assert.equal(B.shows(), 13);
});

test("B09 a server signal never shows anything by itself: while rights are revoked, any version leaves the screen empty", async () => {
  const { w, A } = await reviewedTab();
  w.external({ action: "REVOKE_RIGHTS" });
  for (const v of [w.version(), w.version() + 1, w.version() + 50]) {
    await A.ctl.serverSignal(v);
    await settle();
    assert.equal(A.shows(), 0, `version ${v}`);
    assert.equal(A.ledger(), false);
    assert.notEqual(A.status(), "CURRENT");
  }
});

test("B09 stream down: offline() clears at once, sends nothing, drops a late answer; the next message asks again", async () => {
  const { w, A } = await reviewedTab();
  A.hold(true);
  void A.ctl.act({ action: "STATE" });
  const sent = A.posts();
  A.ctl.offline();
  assert.equal(A.shows(), 0);
  assert.equal(A.status(), "OFFLINE");
  assert.equal(A.ctl.shown(), false);
  A.release();
  await settle();
  assert.equal(A.shows(), 0, "an answer that arrives while the stream is down is not painted");
  await A.ctl.act({ action: "REVOKE_RIGHTS" });
  await A.ctl.revalidate();
  await A.ctl.invalidate(w.external({ action: "NO_OP_REWRITE" }));
  await settle();
  assert.equal(A.posts(), sent, "nothing is sent while the stream is down");
  assert.equal(A.status(), "OFFLINE");
  assert.equal(A.shows(), 0);
  A.hold(false);
  await A.ctl.serverSignal(w.version());
  await settle();
  assert.equal(A.posts(), sent + 1, "back online: one STATE");
  assert.equal(A.status(), "CURRENT");
  assert.equal(A.shows(), 13);
});

test("B09 an answer computed before a server-announced version is never painted, also when it was already on its way", async () => {
  const { w, A } = await reviewedTab();
  A.hold(true);
  void A.ctl.act({ action: "STATE" });
  const v = w.external({ action: "REVOKE_RIGHTS" });
  void A.ctl.serverSignal(v);
  assert.equal(A.shows(), 0);
  A.release();
  await settle();
  A.release();
  await settle();
  assert.equal(A.shows(), 0);
  assert.equal(A.ledger(), false);
  A.hold(false);
  await settle();
  assert.equal(A.status(), "BLOCKED");
});

class FakeES {
  static made: FakeES[] = [];
  url: string;
  closed = false;
  private on: Record<string, ((e: { data?: string }) => void)[]> = {};
  constructor(url: string) {
    this.url = url;
    FakeES.made.push(this);
  }
  addEventListener(type: string, f: (e: { data?: string }) => void): void {
    (this.on[type] ??= []).push(f);
  }
  close(): void {
    this.closed = true;
  }
  fire(type: string, data?: string): void {
    for (const f of this.on[type] ?? []) f({ data });
  }
}
function follower(doc: { hidden: boolean }, showing = () => true) {
  const got: (number | "down")[] = [];
  const live = followServer({ url: "/api/events?tab=x", doc, EventSourceCtor: FakeES, isShowing: showing,
    onVersion: (v: number) => got.push(v), onDown: () => got.push("down") });
  return { live, got, es: () => FakeES.made[FakeES.made.length - 1] };
}
const msg = (o: unknown) => JSON.stringify(o);

test("B09 followServer reports only exact { kind, stateVersion } messages; an unreadable one closes the stream as down", () => {
  const f = follower({ hidden: false });
  assert.equal(f.es().url, "/api/events?tab=x");
  f.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 3 }));
  f.es().fire("error");
  f.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 4 }));
  assert.deepEqual(f.got, [3, "down", 4], "an error is a break; the next message is a version again");
  const bad = ["{", "null", "[]", "5", msg({ kind: STREAM_KIND }), msg({ kind: "other", stateVersion: 1 }), msg({ kind: STREAM_KIND, stateVersion: -1 }),
    msg({ kind: STREAM_KIND, stateVersion: 1.5 }), msg({ kind: STREAM_KIND, stateVersion: "7" }), msg({ kind: STREAM_KIND, stateVersion: 2 ** 53 }),
    msg({ kind: STREAM_KIND, stateVersion: 1, approved: true })];
  for (const data of bad) {
    const g = follower({ hidden: false });
    const made = FakeES.made.length;
    g.es().fire("message", data);
    g.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 9 }));
    assert.deepEqual(g.got, ["down"], data);
    assert.equal(g.es().closed, true, data);
    assert.equal(FakeES.made.length, made, `${data}: no automatic reconnection after an unreadable message`);
  }
  const old = f.es();
  f.live.restart();
  assert.equal(old.closed, true);
  assert.notEqual(f.es(), old);
  old.fire("message", msg({ kind: STREAM_KIND, stateVersion: 99 }));
  f.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 5 }));
  assert.deepEqual(f.got, [3, "down", 4, "down", 5], "a restart is a break; the old stream is ignored");
});

test("B09 followServer holds signals while the page is hidden and showing something, and hands them over first when shown", () => {
  const doc = { hidden: true };
  const f = follower(doc);
  f.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 7 }));
  f.es().fire("error");
  f.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 8 }));
  assert.deepEqual(f.got, []);
  assert.equal(f.live.latest(), 8, "the newest version received, even while it is held");
  doc.hidden = false;
  f.live.flush();
  assert.deepEqual(f.got, [8], "back again before it was shown: only the newest version");
  f.live.flush();
  assert.deepEqual(f.got, [8]);
  doc.hidden = true;
  f.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 9 }));
  f.es().fire("error");
  doc.hidden = false;
  f.live.flush();
  assert.deepEqual(f.got, [8, "down"], "still broken when shown: down wins over the held version");
  let showing = false;
  const g = follower({ hidden: true }, () => showing);
  g.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 1 }));
  g.es().fire("error");
  assert.deepEqual(g.got, [1, "down"], "nothing on screen: nothing is held");
  showing = true;
  g.es().fire("message", msg({ kind: STREAM_KIND, stateVersion: 2 }));
  assert.deepEqual(g.got, [1, "down"]);
});

test("B09 the client code uses no forbidden API, no URL and no timer", () => {
  const forbidden = ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "import(", "setAttribute(\"on", "srcdoc",
    "localStorage", "sessionStorage", "indexedDB", "serviceWorker", "caches.", "document.cookie", "setTimeout", "setInterval", "WebSocket"];
  for (const f of ["viewer/live.js", "viewer/app.js", "viewer/demo-app.js", "viewer/demo-render.js"]) {
    const src = readFileSync(join(REPO_ROOT, f), "utf8");
    for (const api of forbidden) assert.equal(src.includes(api), false, `${f} uses ${api}`);
    assert.equal(/https?:\/\/|url\(|@import/i.test(src), false, `${f} contains a URL`);
  }
  assert.equal(readFileSync(join(REPO_ROOT, "viewer/live.js"), "utf8").match(/new EventSourceCtor\(/g)?.length, 1, "one place opens the stream");
});
