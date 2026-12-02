// D2-V1B generalisation checks (ADR-0012): no case-specific application code, a hash-locked case catalog, and fail-closed
// validation of every case definition against its own snapshot, register, spec and editorial template.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as demo from "../../src/demo-editorial/demo.ts";
import * as server from "../../tools/local-viewer/server.ts";
import { readJson, ROOT } from "../helpers/fixtures.ts";
import { ARC, MUSEUM } from "../helpers/d2_v1b.ts";

const api = demo as Record<string, any>;
const srv = server as Record<string, any>;
const catalog = readJson("viewer/demo-cases.json") as Record<string, any>;
const museumDef = (): Record<string, any> => structuredClone(catalog.cases.find((x: any) => x.caseId === MUSEUM));

test("D2-V1B G01 the generalised path has no source-ID, record-name or field-name literals of any case", () => {
  const files = [
    ...readdirSync(join(ROOT, "src", "demo-editorial")).filter((f) => f.endsWith(".ts")).map((f) => join("src", "demo-editorial", f)),
    "viewer/demo-app.js", "viewer/demo-render.js", "viewer/demo.html", "viewer/live.js", "tools/local-viewer/server.ts",
  ];
  // The frozen D2-V1A protocol names SET_LEDGER_IN_SERVICE / SET_LEDGER_NOT_RECORDED stay (ADR-0012); the ARC field values
  // as quoted literals do not.
  const re = /src:(?:arc|exh|acc)-|\b(?:ARC|EXH|ACC)-\d|clm:(?:arc|exh|acc)|ref-(?:arc|exh|acc)|serviceStatus|proposalStatus|exhibitionStatus|accessionStatus|"IN_SERVICE"|"NOT_RECORDED"|LOAN_ONLY|ACCESSIONED/;
  const hits = files.flatMap((f) => readFileSync(join(ROOT, f), "utf8").split("\n").map((line, i) => [f, i + 1, line] as const).filter(([, , l]) => re.test(l)))
    .map(([f, n, l]) => `${f}:${n}: ${l.trim().slice(0, 120)}`);
  assert.deepEqual(hits, []);
});

test("D2-V1B G02 the server loads both cases from the hash-locked catalog through one loader", () => {
  assert.equal(typeof srv.loadDemoCases, "function", "loadDemoCases is missing");
  const cases = srv.loadDemoCases();
  assert.equal(cases.defaultCaseId, ARC);
  assert.deepEqual(cases.order, [ARC, MUSEUM]);
  for (const id of cases.order) assert.deepEqual(api.caseProblems(cases.cases[id]), [], id);
  const manifest = readJson("reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json") as { files: Record<string, string> };
  for (const [rel, sha] of Object.entries(manifest.files)) {
    assert.equal(createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex"), sha, rel);
  }
});

test("D2-V1B G03 malformed case definitions, undeclared record fields and inconsistent change targets fail closed", () => {
  assert.equal(typeof api.caseProblems, "function", "caseProblems is missing");
  assert.equal(typeof srv.loadDemoCases, "function", "loadDemoCases is missing");
  const good = srv.loadDemoCases().cases[MUSEUM];
  const variant = (f: (t: Record<string, any>) => void) => {
    const t = { ...good, case: structuredClone(good.case), base: { ...good.base, snapshot: structuredClone(good.base.snapshot), register: structuredClone(good.base.register) } };
    f(t);
    return api.caseProblems(t) as string[];
  };
  const expectBad = (label: string, f: (t: Record<string, any>) => void) => assert.ok(variant(f).length > 0, label);
  expectBad("unknown case key", (t) => { t.case.approved = true; });
  expectBad("unknown intake key", (t) => { t.case.intake[0].publish = "yes"; });
  expectBad("intake source absent from snapshot", (t) => { t.case.intake[1].sourceId = "src:acc-99"; });
  expectBad("status field absent from record", (t) => { t.case.intake[1].statusField = "ownerName"; });
  expectBad("record field not declared in the rights register", (t) => {
    const a = t.base.snapshot.assets[1];
    a.content.curatorComment = "Fictional comment.";
  });
  expectBad("rights value outside the known set", (t) => { t.base.register.sources[1].textFields.title = "MAYBE"; });
  expectBad("change original differs from the record", (t) => { t.case.change.original = "DEACCESSIONED"; });
  expectBad("change to the same value", (t) => { t.case.change.changed = t.case.change.original; });
  expectBad("change to unsafe text", (t) => { t.case.change.changed = "<b>x</b>"; });
  expectBad("cited claim missing from the spec", (t) => { t.case.change.claimId = "clm:acc24-missing"; });
  expectBad("rights target outside the case", (t) => { t.case.rightsSourceId = "src:exh-99"; });
  expectBad("unknown authorship label", (t) => { t.case.authorship = "AI_GENERATED"; });
  expectBad("receipt scenario token malformed", (t) => { t.case.createdForScenario = "d2 museum"; });
  assert.deepEqual(variant(() => undefined), [], "the unmodified case passes");
});

test("D2-V1B G03 an editorial template citing a field outside its case withholds every question", () => {
  const good = srv.loadDemoCases().cases[MUSEUM];
  const ed = structuredClone(good.editorial);
  ed.sourceRefs[1].field = "ownerName";
  const t = { ...good, editorial: ed };
  const e = api.evaluateDemo(t, api.initialDemoState());
  assert.ok(e.gate.reasons.includes("EDITORIAL_INVALID"), e.gate.reasons.join(","));
  assert.equal(e.drafts, null);
  const ed2 = structuredClone(good.editorial);
  ed2.sourceRefs[0].sourceRefId = "ref-arc01-proposal";
  const e2 = api.evaluateDemo({ ...good, editorial: ed2 }, api.initialDemoState());
  assert.ok(e2.gate.reasons.includes("EDITORIAL_INVALID"), "a question citing a reference that is not declared is refused");
});

test("D2-V1B G04 the server refuses to start when the case catalog or a case fixture differs from the frozen manifest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "d2v1b-copy-"));
  try {
    for (const d of ["src", "viewer", "tools", "tests", "reports", ".kiro"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(dir, "package.json"));
    const w = await server.startViewer({ root: dir });
    await w.close();
    const p = join(dir, "tests/fixtures/d2_v1b/exh-acc-register-v1.json");
    writeFileSync(p, readFileSync(p, "utf8").replace('"accessionStatus": "DEMO_OWNED"', '"accessionStatus": "RESTRICTED"'));
    // A server that does start (the defect under test) is closed again so that the test process can end.
    await assert.rejects(async () => {
      const x = await server.startViewer({ root: dir });
      await x.close();
    }, /does not match the frozen manifest/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
