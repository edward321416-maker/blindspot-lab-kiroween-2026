// Deterministic B5.2 evidence (reports/evidence/B5_2_OUTPUT_POLICY_EVIDENCE.json), shared by tests/b5_2 and
// tools/b5_2-evidence.ts. No clock, paths or environment data. Synthetic fictional fixtures only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { integrate } from "../../src/integration/pipeline.ts";
import { run } from "../../src/runtime/run.ts";
import { validate } from "../../src/validator/validate.ts";
import { ADAPTER_VERSION, adaptVisitorOutput, POLICY_VERSION } from "../../src/output-policy/adapter.ts";
import type { VisitorOutput } from "../../src/output-policy/adapter.ts";
import { B5_2_DIR, buildInput, checkCase, FROZEN_MANIFEST_PATH, loadArcRegister, loadArcSnapshot, loadArcSpec, loadCaseFile } from "./b5_2-cases.ts";
import { applyPatch, ROOT } from "./fixtures.ts";

export const B5_2_EVIDENCE_VERSION = "b5.2-1";
export const B5_2_EVIDENCE_PATH = "reports/evidence/B5_2_OUTPUT_POLICY_EVIDENCE.json";

const sha256File = (rel: string): string => createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex");

function genuine(spec: unknown, snapshot: unknown, register: unknown, script: unknown): VisitorOutput {
  const validation = validate(spec, snapshot, { mode: "STANDARD" });
  const runtime = run(spec, snapshot, script, { mode: "STANDARD", validation });
  return adaptVisitorOutput({ spec, snapshot, script, validation, runtime, register, context: loadCaseFile().defaultContext });
}

const summaryOf = (name: string, o: VisitorOutput) => ({
  step: name, kind: o.kind, codes: o.codes, blocks: o.blocks.length, pendingSinks: o.pending.map((p) => p.sink),
  publishable: o.publishable, historicalTruthVerified: o.historicalTruthVerified, sourceDigest: o.sourceDigest, outputDigest: o.outputDigest,
});

export function b52Evidence() {
  const file = loadCaseFile();
  const cases = file.cases.map((c) => {
    const input = buildInput(c, file);
    const out = adaptVisitorOutput(input);
    const problems = checkCase(c, out, input);
    return {
      id: c.id, group: c.group, benign: c.benign, knownFalseBlock: c.knownFalseBlock,
      expectedKind: c.expect.kind, actualKind: out.kind, requiredCodes: c.expect.requiredCodes, codes: out.codes,
      pass: problems.length === 0, problems, blocks: out.blocks.length, pending: out.pending.length,
      sourceDigest: out.sourceDigest, outputDigest: out.outputDigest,
    };
  });
  const byGroup = Object.fromEntries(["S", "E", "R", "D"].map((g) => {
    const list = cases.filter((x) => x.group === g);
    return [g, { cases: list.length, pass: list.filter((x) => x.pass).length, fail: list.filter((x) => !x.pass).length }];
  }));
  const negatives = cases.filter((x) => !x.benign);
  const benign = cases.filter((x) => x.benign);
  const summary = {
    total: cases.length, pass: cases.filter((x) => x.pass).length, fail: cases.filter((x) => !x.pass).length, byGroup,
    negatives: negatives.length,
    falseAllows: negatives.filter((x) => x.actualKind === "DEMO_PREVIEW").length,
    benign: benign.length,
    benignPreviewed: benign.filter((x) => x.actualKind === "DEMO_PREVIEW").length,
    benignHeldByDesign: benign.filter((x) => x.actualKind !== "DEMO_PREVIEW" && !x.knownFalseBlock && x.expectedKind !== "DEMO_PREVIEW").map((x) => x.id),
    knownFalseBlocks: benign.filter((x) => x.knownFalseBlock && x.actualKind !== "DEMO_PREVIEW").map((x) => x.id),
    unexpectedFalseBlocks: benign.filter((x) => x.expectedKind === "DEMO_PREVIEW" && x.actualKind !== "DEMO_PREVIEW").map((x) => x.id),
  };

  // Two-record DEMO_SIMULATION story (ARC-01 plan PROPOSED, ARC-02 ledger NOT_RECORDED), all through genuine B2/B3.
  const snapshot = loadArcSnapshot();
  const register = loadArcRegister();
  const mutated = applyPatch(snapshot, [
    { op: "replace", path: "/assets/1/content/serviceStatus", value: "IN_SERVICE" },
    { op: "replace", path: "/assets/1/sha256", value: "17f34ef1da101f8e44b9f8cb2668a867480a783541faf2760b4a9f577690aaee" },
  ]);
  const status = (s: string[]) => applyPatch(register, [{ op: "replace", path: "/sources/1/status", value: s }]);
  const preview = genuine(loadArcSpec("arc-preview"), snapshot, register, file.scripts.PREVIEW);
  const demo = genuine(loadArcSpec("arc-demo"), snapshot, register, file.scripts.DEMO);
  const changed = genuine(loadArcSpec("arc-demo"), mutated, register, file.scripts.DEMO);
  const revoked = genuine(loadArcSpec("arc-demo"), snapshot, status(["DEMO_OWNED", "REVOKED"]), file.scripts.DEMO);
  const restored = genuine(loadArcSpec("arc-demo"), snapshot, status(["DEMO_OWNED", "REVOKED", "DEMO_OWNED"]), file.scripts.DEMO);
  const demoSteps = [
    summaryOf("quote preview (no questions)", preview),
    summaryOf("two-question demo", demo),
    summaryOf("ledger serviceStatus NOT_RECORDED -> IN_SERVICE", changed),
    summaryOf("ledger rights DEMO_OWNED -> REVOKED", revoked),
    summaryOf("ledger rights restored", restored),
  ];

  // Genuine route: B4 integrate() over the same spec bytes binds the same B2 report and B3 result the adapter checked.
  const specRel = `${B5_2_DIR}/arc-preview.json`;
  const specText = readFileSync(join(ROOT, specRel), "utf8");
  const record = integrate("B5.2-ARC-PREVIEW", specText, snapshot, file.scripts.PREVIEW, { mode: "STANDARD" });
  const viaText = genuine(JSON.parse(specText), snapshot, register, file.scripts.PREVIEW);
  const route = {
    path: "validateText/validate (B1+B2) -> run (B3) -> integrate record (B4) -> adaptVisitorOutput (B5.2)",
    integrateRecordSha256: record.recordSha256,
    specTextSha256: record.inputs.specTextSha256,
    validationVerdict: record.validation.verdict,
    validationReportSha256: record.validation.reportSha256,
    runtimeResultSha256: record.runtime.resultSha256,
    adapterKind: viaText.kind,
    adapterBindings: viaText.bindings,
    consistent: viaText.bindings.validationReportSha256 === record.validation.reportSha256
      && viaText.bindings.runtimeResultSha256 === record.runtime.resultSha256
      && viaText.bindings.specSha256 === record.inputs.specSha256
      && viaText.bindings.snapshotSha256 === record.inputs.snapshotSha256,
  };

  return {
    evidenceVersion: B5_2_EVIDENCE_VERSION,
    policyVersion: POLICY_VERSION,
    adapterVersion: ADAPTER_VERSION,
    casesVersion: file.casesVersion,
    frozenManifest: { path: FROZEN_MANIFEST_PATH, sha256: sha256File(FROZEN_MANIFEST_PATH) },
    scope: "Public developer regression cases frozen before implementation; not a blind or independent human evaluation. "
      + "DEMO_SIMULATION is not an approval; publishable and historicalTruthVerified are always false.",
    summary,
    cases,
    demo: {
      records: ["ARC-01 plan (proposalStatus=PROPOSED)", "ARC-02 ledger (serviceStatus=NOT_RECORDED)"],
      steps: demoSteps,
      sourceDigestChangedOnMutation: changed.sourceDigest !== demo.sourceDigest,
      sourceDigestChangedOnRevocation: revoked.sourceDigest !== demo.sourceDigest,
      restoreIsNotApproval: restored.kind === "NEEDS_REVIEW",
    },
    route,
  };
}

export const b52EvidenceText = (): string => JSON.stringify(b52Evidence(), null, 2) + "\n";
