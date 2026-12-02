// R2.2 authoring adapter: bridge from user records and grounded evidence to the unchanged B1 -> B5.2 chain (ADR-0015).
// Builds a v0.2 snapshot, a visitor-output-0.1 rights register and two ExperienceSpec v0.2 texts, then runs the genuine
// validateText (B1+B2) -> run (B3) -> integrate (B4) -> adaptVisitorOutput (B5.2), exactly as the local viewer does.
// The quote spec carries only exact quotations. The draft spec adds the model's questions as research-task text, which
// B5.2 must hold as unreviewed model text: that is the evidence that the original policy still governs model wording.
import { canonicalSha256, sha256Hex } from "../src/contract/jcs.ts";
import { parseJsonText } from "../src/contract/spec.ts";
import { integrate } from "../src/integration/pipeline.ts";
import type { IntegrationRecord } from "../src/integration/pipeline.ts";
import { adaptVisitorOutput } from "../src/output-policy/adapter.ts";
import type { VisitorOutput } from "../src/output-policy/adapter.ts";
import { run } from "../src/runtime/run.ts";
import type { RuntimeResult } from "../src/runtime/run.ts";
import { validateText } from "../src/validator/validate.ts";
import type { ValidationResult } from "../src/validator/validate.ts";
import type { DocId, DraftQuestion, RightsStatus, SourceRecord } from "./contract.ts";

const SYNTHETIC_RIGHTS_URI = "urn:recollection:synthetic:test-input-only";
export const CONTEXT = { mode: "STANDARD" as const, ageBand: "ADULT_GENERAL" };
export const QUOTE_SCRIPT = [{ event: "user:start" }, { node: "n_quotes" }, { node: "n_cmp" }];
export const DRAFT_SCRIPT = [...QUOTE_SCRIPT, { node: "n_questions" }];

export const sourceIdOf = (d: DocId): string => `src:${d}`;
export const claimIdOf = (evidenceKey: string): string => `clm:ev-${evidenceKey}`;

export interface Snapshot { snapshotVersion: string; snapshotId: string; assets: { id: string; provider: string; canonicalUrl: string; rightsUri: string; license: string;
  mediaType: string; retrievedAt: string; attribution: string; content: Record<string, string>; sha256: string }[] }
export interface Register { registerVersion: string; registerId: string; reviewMode: string; context: { language: string; ageBand: string }; baseline: { snapshotSha256: string };
  sources: { sourceId: string; label: string; status: string[]; textFields: Record<string, string>; media: string }[] }

export function buildSnapshot(records: SourceRecord[]): Snapshot {
  return {
    snapshotVersion: "0.2", snapshotId: "snap:authoring-session",
    assets: records.map((r) => {
      const content = { title: r.title, text: r.text };
      return { id: sourceIdOf(r.docId), provider: "SYNTHETIC_FIXTURE", canonicalUrl: `urn:recollection:synthetic:authoring-${r.docId}`, rightsUri: SYNTHETIC_RIGHTS_URI,
        license: "CC0-1.0", mediaType: "application/json", retrievedAt: "2026-11-22T00:00:00Z",
        attribution: "Fictional synthetic record pasted by the user into the Re:Collection authoring MVP. Not a real museum object, document or historical fact.",
        content, sha256: canonicalSha256(content) };
    }),
  };
}

export function buildRegister(records: SourceRecord[], rights: Record<DocId, RightsStatus[]>, language: string, baselineSnapshotSha256: string): Register {
  return {
    registerVersion: "visitor-output-0.1", registerId: "reg:authoring-session", reviewMode: "DEMO_SIMULATION",
    context: { language, ageBand: CONTEXT.ageBand }, baseline: { snapshotSha256: baselineSnapshotSha256 },
    sources: records.map((r) => ({ sourceId: sourceIdOf(r.docId), label: r.label, status: [...rights[r.docId]], textFields: { title: "DEMO_OWNED", text: "DEMO_OWNED" }, media: "NONE" })),
  };
}

/** One located evidence span in the current records. */
export interface Span { key: string; docId: DocId; field: "title" | "text"; start: number; end: number; quote: string }

function specText(records: SourceRecord[], spans: Span[], language: string, questions: DraftQuestion[] | null): string {
  const titleClaims = records.map((r) => ({ id: `clm:title-${r.docId}`, statement: r.title, claimKind: "HISTORICAL_FACT", sourceId: sourceIdOf(r.docId),
    locator: { field: "title", start: 0, end: r.title.length, quoteSha256: sha256Hex(r.title) }, status: "PROPOSED" }));
  const evidenceClaims = spans.map((s) => ({ id: claimIdOf(s.key), statement: s.quote, claimKind: "HISTORICAL_FACT", sourceId: sourceIdOf(s.docId),
    locator: { field: s.field, start: s.start, end: s.end, quoteSha256: sha256Hex(s.quote) }, status: "PROPOSED" }));
  const unknownClaims = (questions ?? []).map((q) => ({ id: `clm:review-${q.questionId.toLowerCase()}`, statement: "Whether this question is fair to the records needs a human review.",
    claimKind: "UNKNOWN", status: "PROPOSED" }));
  const nodes: unknown[] = [
    { id: "n_quotes", type: "info-panel@1", params: { heading: "Source quotes", claimIds: evidenceClaims.map((c) => c.id) } },
    { id: "n_cmp", type: "compare-cards@1", params: { leftSourceId: sourceIdOf(records[0].docId), rightSourceId: sourceIdOf(records[1].docId),
      rows: [{ label: "Title", leftClaimId: titleClaims[0].id, rightClaimId: titleClaims[1].id }] } },
  ];
  const states = ["intro", "explore", "quoted", "complete"];
  const transitions = [{ from: "intro", event: "user:start", to: "explore" }, { from: "explore", event: "n_quotes.read", to: "quoted" },
    { from: "quoted", event: "n_cmp.compared", to: "complete" }];
  if (questions !== null) {
    nodes.push({ id: "n_questions", type: "research-task@1", params: { questions: questions.map((q, i) => ({ text: q.text, unknownClaimId: unknownClaims[i].id })), suggestedEvidence: [] } });
    states.splice(3, 0, "compared");
    transitions[2] = { from: "quoted", event: "n_cmp.compared", to: "compared" };
    transitions.push({ from: "compared", event: "n_questions.completed", to: "complete" });
  }
  const spec = {
    schemaVersion: "0.2", specId: questions === null ? "xs:authoring-quotes" : "xs:authoring-draft",
    claims: [...titleClaims, ...evidenceClaims, ...unknownClaims],
    plan: { audience: { ageBand: CONTEXT.ageBand, language }, learningObjective: { statement: "Visitors compare what two fictional records state, using exact quotes.", level: "ANALYZE" },
      objects: records.map((r) => sourceIdOf(r.docId)), allowedPrimitives: questions === null ? ["info-panel@1", "compare-cards@1"] : ["info-panel@1", "compare-cards@1", "research-task@1"], refusals: [] },
    graph: { nodes, edges: [], stateMachine: { states, initial: "intro", terminal: ["complete"], transitions } },
  };
  return JSON.stringify(spec);
}

export interface ChainRun {
  specText: string; validation: ValidationResult; runtime: RuntimeResult; record: IntegrationRecord; output: VisitorOutput; chainProblems: string[];
}
/** The genuine chain, as in src/local-viewer/scenarios.ts. No decision is made here. */
export function runChain(spec: string, snapshot: Snapshot, register: Register, script: unknown[], language: string): ChainRun {
  const mode = CONTEXT.mode;
  const validation = validateText(spec, snapshot, { mode });
  const parsed = parseJsonText(spec);
  const value = parsed.issues.length === 0 ? parsed.value : undefined;
  const runtime = run(value, snapshot, structuredClone(script), { mode, validation });
  const record = integrate("AUTHORING", spec, snapshot, structuredClone(script), { mode });
  const output = adaptVisitorOutput({ spec: value, snapshot, script: structuredClone(script), validation, runtime, register, context: { mode, language, ageBand: CONTEXT.ageBand } });
  const chainProblems: string[] = [];
  if (record.validation.reportSha256 !== validation.reportSha256) chainProblems.push("B4_B2_REPORT_MISMATCH");
  if (record.runtime.resultSha256 !== runtime.resultSha256) chainProblems.push("B4_B3_RESULT_MISMATCH");
  if (output.bindings.validationReportSha256 !== validation.reportSha256) chainProblems.push("B5_B2_REPORT_MISMATCH");
  if (output.bindings.runtimeResultSha256 !== runtime.resultSha256) chainProblems.push("B5_B3_RESULT_MISMATCH");
  return { specText: spec, validation, runtime, record, output, chainProblems };
}

export const quoteSpecText = (records: SourceRecord[], spans: Span[], language: string): string => specText(records, spans, language, null);
export const draftSpecText = (records: SourceRecord[], spans: Span[], language: string, questions: DraftQuestion[]): string => specText(records, spans, language, questions);
