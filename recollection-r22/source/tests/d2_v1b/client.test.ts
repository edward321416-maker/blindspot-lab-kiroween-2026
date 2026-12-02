// D2-V1B: the unchanged bounded renderer and controller (viewer/demo-render.js) show the museum case from real server
// answers; revocation clears every region and a delayed answer computed before the revocation is never painted.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { startViewer } from "../../tools/local-viewer/server.ts";
import type { Viewer } from "../../tools/local-viewer/server.ts";
import { createDemoController, validateDemoView } from "../../viewer/demo-render.js";
import { tokenOf } from "../helpers/d2_v0-http.ts";
import { FakeDocument } from "../helpers/fake-dom.ts";
import type { FakeNode } from "../helpers/fake-dom.ts";
import { ACC_TEXT, ACC_VALUES, client, DRAFT_STRINGS, excludes, EXH_TEXT, MUSEUM } from "../helpers/d2_v1b.ts";
import { demoPost } from "../helpers/d2_v1a-steps.ts";

let v: Viewer;
let token: string;
before(async () => {
  v = await startViewer();
  token = await tokenOf(v.port);
});
after(async () => {
  await v.close();
});

const sha256Hex = async (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
function harness() {
  const doc = new FakeDocument();
  const regions: Record<string, FakeNode> = Object.fromEntries(["status", "intake", "editorial", "preview", "questions", "change", "trace"].map((k) => [k, doc.createElement("div")]));
  let hold = false;
  const queue: (() => void)[] = [];
  const post = async (req: Record<string, unknown>) => {
    const r = await demoPost(v.port, token, JSON.stringify(req));
    if (hold) await new Promise<void>((ok) => queue.push(ok));
    return { status: r.status, json: r.json };
  };
  const settled: string[] = [];
  const ctl = createDemoController({ doc, regions, post, sha256Hex, onSettled: (s: string) => settled.push(s) });
  const text = () => Object.values(regions).map((n) => n.textContent).join("\n");
  const qBlocks = () => regions.questions.all().filter((n) => n.getAttribute("data-q-block") !== null).length;
  return { regions, ctl, text, qBlocks, settled, setHold: (h: boolean) => { hold = h; }, release: () => queue.splice(0).forEach((f) => f()) };
}

test("D2-V1B C01 the renderer shows the museum case: records, authorship, two reviewed questions and a source-labelled trace", async () => {
  const c = client(v.port, token);
  await c.demo("SELECT_CASE", { caseId: MUSEUM });
  await c.demo("RESET");
  const raw = await c.review();
  assert.deepEqual(validateDemoView(raw), { ok: true }, "the client validator accepts the generalised view");
  const h = harness();
  await h.ctl.act({ action: "STATE" });
  assert.equal(h.regions.status.getAttribute("data-state"), "CURRENT");
  assert.equal(h.qBlocks(), 2);
  const intake = h.regions.intake.textContent;
  for (const s of ["EXH-11 전시 계획서 · ACC-24 입수 등록부 (가상 박물관 기록)", "EXH-11 (fictional exhibition plan)", "ACC-24 (fictional accession register)", "PROPOSED", "ACCESSIONED",
    "exhibitionStatus", "accessionStatus"]) assert.ok(intake.includes(s), `intake lacks ${s}`);
  const caseButtons = h.regions.intake.all().filter((n) => (n.getAttribute("data-focus-key") ?? "").startsWith("case-"));
  assert.deepEqual(caseButtons.map((n) => n.getAttribute("data-focus-key")), ["case-arc-archive-detective", "case-exh-acc-museum"]);
  assert.ok(h.regions.editorial.textContent.includes("DEVELOPER_SESSION_EDITORIAL_TEMPLATE"), "the editorial screen names the authorship");
  assert.ok(h.regions.trace.textContent.includes("EXH-11 전시 계획서 · exhibitionStatus 항목"), "the trace names sources by their editorial labels");
  assert.ok(h.regions.change.textContent.includes("accessionStatus"), "the change screen names the change target field");
  assert.deepEqual(excludes("rendered", h.text(), DRAFT_STRINGS), []);
});

test("D2-V1B C02 revocation clears every region and a delayed pre-revocation answer is never painted", async () => {
  const c = client(v.port, token);
  await c.demo("SELECT_CASE", { caseId: MUSEUM });
  await c.demo("RESET");
  await c.review();
  const h = harness();
  await h.ctl.act({ action: "STATE" });
  assert.equal(h.qBlocks(), 2);
  h.setHold(true);
  const pending = h.ctl.revalidate();
  await new Promise((r) => setTimeout(r, 50));
  const rv = await c.demo("REVOKE_RIGHTS");
  await h.ctl.serverSignal(rv.stateVersion);
  assert.equal(h.qBlocks(), 0, "cleared at once on the server signal");
  assert.deepEqual(excludes("after signal", h.text(), [...ACC_TEXT, ...EXH_TEXT]), []);
  h.setHold(false);
  h.release();
  await pending;
  for (let i = 0; i < 50 && h.regions.status.getAttribute("data-state") !== "BLOCKED"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.regions.status.getAttribute("data-state"), "BLOCKED");
  assert.equal(h.qBlocks(), 0, "the delayed answer did not repaint the questions");
  assert.deepEqual(excludes("after the late answer", h.text(), [...ACC_TEXT, ...ACC_VALUES, ...EXH_TEXT]), []);
  await c.demo("RESET");
});
