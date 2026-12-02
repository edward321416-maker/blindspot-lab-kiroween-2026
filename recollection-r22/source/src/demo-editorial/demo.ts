// D2-V1A demo editorial gate (ADR-0009), generalised to data-only demo cases in D2-V1B (ADR-0012). Pure: the loopback
// server passes in the trusted fixtures and owns the state. Every evaluation re-runs the genuine chain (validateText ->
// run -> integrate -> adaptVisitorOutput) on the current source and rights state and re-checks it with the D2-V0 guard.
// Questions come only from the case's trusted editorial template, never from a model spec; they are shown only while two
// current DemoEditorialReceipts bind their exact text, options, evidence, source, rights, spec, adapter output, policy,
// language and goal. A case says which records it shows, which one field the S04 change may rewrite and whose rights the
// S04 rights controls act on; no source id, field or value of any case appears in this code. No I/O, clock, randomness
// or dynamic code.
import { canonicalSha256, isPlainObject, sha256Hex } from "../contract/jcs.ts";
import { parseJsonText } from "../contract/spec.ts";
import { integrate } from "../integration/pipeline.ts";
import { guardOutput } from "../local-viewer/api.ts";
import type { ScenarioRun, Trusted } from "../local-viewer/scenarios.ts";
import { adaptVisitorOutput, POLICY_VERSION } from "../output-policy/adapter.ts";
import type { VisitorOutput } from "../output-policy/adapter.ts";
import { hasInvisibleChar } from "../output-policy/text-policy.ts";
import { run } from "../runtime/run.ts";
import { unsafeTextReason } from "../validator/unsafe-text.ts";
import { validateText } from "../validator/validate.ts";
import { ACTIONS, AUTHORSHIP, BINDING_REASONS, CASE_FIXTURE_KEYS, CASE_ID, CASE_KEYS, CHANGE_KEYS, CHOICE_IDS, CLOSURE, DEMO_API_VERSION, DEMO_COPY,
  EDITORIAL_POLICY_VERSION, INTAKE_KEYS, QUESTION_IDS, RECEIPT_KEYS, RECEIPT_VERSION, SCENARIO_TOKEN, SOURCE_REF_ID, STANCES, TEXT_RIGHTS, VIEW_VERSION } from "./contract.ts";
import type { Binding, ChoiceEvent, DemoCaseDef, Draft, Editorial, QuestionView, Receipt, Variant } from "./contract.ts";

/** A case definition with the two spec texts it names, already read and hash-checked by the server. */
export interface DemoCase extends DemoCaseDef { previewSpecText: string; draftSpecText: string }
/** A trusted base (snapshot, register, scripts, context) together with the demo case built on it. */
export type DemoBase = Trusted & { demoCase?: DemoCase };
export interface DemoTrusted {
  base: DemoBase; case: DemoCase; editorial: Editorial; specV1Text: string; demoSpecText: string; script: unknown[]; context: Trusted["catalog"]["context"];
}
export interface DemoState {
  stateVersion: number;
  /** Which value the case's declared change field holds now. */
  variant: Variant;
  /** Full rights event log of the case's rights target (display only). */
  rightsLog: string[];
  /** Rights history of the rights target since the last demo preparation: the B5.2 register status, so restoration stays held. */
  rightsSincePrep: string[];
  /** Source version the experience was last prepared (reviewed) for. */
  prepared: { variant: Variant };
  receipts: Receipt[];
  choices: ChoiceEvent[];
  reviewCounter: number;
  eventCounter: number;
  lastChange: { kind: string; contentChanged: boolean };
}
type Chain = { output: VisitorOutput; snapshot: any; register: any; spec: unknown; b2Verdict: string; b4RecordSha256: string; problems: string[] };

/** Label of the B4 integration record the demo gate computes (unchanged since D2-V1A, so earlier digests stay valid). */
const INTEGRATION_LABEL = "D2-V1A";
const HEX64 = /^[0-9a-f]{64}$/;
const FIELD = /^[a-z][a-zA-Z0-9]{0,31}$/;
const SOURCE = /^src:[a-z0-9][a-z0-9._-]{2,63}$/;
const has = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const last = (xs: readonly string[]): string | undefined => xs[xs.length - 1];
const sameKeys = (o: unknown, keys: readonly string[]): boolean => isPlainObject(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/** Combine a trusted base with its demo case and editorial template. `demoCase` defaults to the case attached to the base. */
export function loadDemoTrusted(base: DemoBase, editorial: unknown, specV1Text?: string, demoCase?: DemoCase): DemoTrusted {
  const c = demoCase ?? base.demoCase;
  if (c === undefined) throw new Error("no demo case is attached to this trusted base");
  return { base, case: c, editorial: editorial as Editorial, specV1Text: specV1Text ?? c.previewSpecText, demoSpecText: c.draftSpecText,
    script: base.catalog.scripts[c.script], context: base.catalog.context };
}

export function initialDemoState(stateVersion = 0): DemoState {
  return { stateVersion, variant: "ORIGINAL", rightsLog: ["DEMO_OWNED"], rightsSincePrep: ["DEMO_OWNED"], prepared: { variant: "ORIGINAL" },
    receipts: [], choices: [], reviewCounter: 0, eventCounter: 0, lastChange: { kind: "NONE", contentChanged: false } };
}

const currentRights = (s: DemoState): string => s.rightsLog[s.rightsLog.length - 1];
const valueOf = (t: DemoTrusted, v: Variant): string => (v === "ORIGINAL" ? t.case.change.original : t.case.change.changed);

/** Trusted snapshot for a variant; the content hash is recomputed exactly as a trusted snapshot generator would. */
function snapshotFor(t: DemoTrusted, v: Variant): any {
  const snap = structuredClone(t.base.snapshot) as any;
  const a = snap.assets.find((x: any) => x.id === t.case.change.sourceId);
  if (a === undefined) return snap;
  a.content[t.case.change.field] = valueOf(t, v);
  a.sha256 = canonicalSha256(a.content);
  return snap;
}
/** The experience prepared for a source version: the original is the case's spec text; the change re-binds the cited claim. */
function specTextFor(t: DemoTrusted, v: Variant): string {
  if (v === "ORIGINAL") return t.specV1Text;
  const value = valueOf(t, v);
  const spec = JSON.parse(t.specV1Text);
  const c = spec.claims.find((x: any) => x.id === t.case.change.claimId);
  if (c !== undefined) {
    c.statement = value;
    c.locator = { field: t.case.change.field, start: 0, end: value.length, quoteSha256: sha256Hex(value) };
  }
  return JSON.stringify(spec, null, 2) + "\n";
}
function registerFor(t: DemoTrusted, s: DemoState): any {
  const reg = structuredClone(t.base.register) as any;
  reg.baseline.snapshotSha256 = canonicalSha256(snapshotFor(t, s.prepared.variant));
  const entry = reg.sources.find((x: any) => x.sourceId === t.case.rightsSourceId);
  if (entry !== undefined) entry.status = [...s.rightsSincePrep];
  return reg;
}
function chain(t: DemoTrusted, specText: string, snapshot: unknown, register: unknown): Chain {
  const mode = t.context.mode;
  const validation = validateText(specText, snapshot, { mode });
  const parsed = parseJsonText(specText);
  const spec = parsed.issues.length === 0 ? parsed.value : undefined;
  const runtime = run(spec, snapshot, t.script, { mode, validation });
  const record = integrate(INTEGRATION_LABEL, specText, snapshot, t.script, { mode });
  const output = adaptVisitorOutput({ spec, snapshot, script: t.script, validation, runtime, register, context: t.context });
  const problems: string[] = [];
  if (record.validation.reportSha256 !== validation.reportSha256 || record.runtime.resultSha256 !== runtime.resultSha256) problems.push("B4_MISMATCH");
  if (output.bindings.validationReportSha256 !== validation.reportSha256 || output.bindings.runtimeResultSha256 !== runtime.resultSha256) problems.push("B5_MISMATCH");
  problems.push(...guardOutput({ output, snapshot, register, spec } as unknown as ScenarioRun));
  return { output, snapshot, register, spec, b2Verdict: validation.verdict, b4RecordSha256: record.recordSha256, problems };
}

const safe = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 300 && unsafeTextReason(s) === null && !hasInvisibleChar(s);

/**
 * D2-V1B (ADR-0012): closed check of a demo case against its own trusted snapshot, register and spec. Any problem means the
 * case is not used (the server refuses to start, and the gate withholds every question). Returns reason codes only.
 * - Every record field of an intake source must be declared in the register with a known text-rights value, and every
 *   declared field must exist: an unknown or undeclared field fails closed.
 * - The change target must be an intake field whose current value is the declared original, and the declared claim must
 *   cite that field; the changed value must be different safe text.
 */
export function caseProblems(t: DemoTrusted): string[] {
  const p: string[] = [];
  const c = t.case as unknown as Record<string, any>;
  if (!sameKeys(c, [...CASE_KEYS, "previewSpecText", "draftSpecText"])) return ["CASE_SHAPE"];
  if (typeof c.caseId !== "string" || !CASE_ID.test(c.caseId)) p.push("CASE_ID");
  if (typeof c.createdForScenario !== "string" || !SCENARIO_TOKEN.test(c.createdForScenario)) p.push("CASE_SCENARIO_TOKEN");
  if (!safe(c.title) || !safe(c.intro)) p.push("CASE_COPY");
  if (!has(AUTHORSHIP, c.authorship)) p.push("CASE_AUTHORSHIP");
  if (!sameKeys(c.fixtures, CASE_FIXTURE_KEYS) || !CASE_FIXTURE_KEYS.every((k) => typeof c.fixtures[k] === "string")) p.push("CASE_FIXTURES");
  if (!Array.isArray(t.script) || typeof c.previewSpecText !== "string" || typeof c.draftSpecText !== "string") p.push("CASE_SCRIPT");
  const snap = t.base.snapshot as any;
  const reg = t.base.register as any;
  if (!isPlainObject(snap) || !Array.isArray(snap.assets) || !isPlainObject(reg) || !Array.isArray(reg.sources)) return [...p, "CASE_FIXTURE_SHAPE"];
  const intake = Array.isArray(c.intake) ? c.intake : [];
  if (intake.length < 1 || intake.length > 4) p.push("CASE_INTAKE");
  const ids = new Set<string>();
  for (const it of intake) {
    if (!sameKeys(it, INTAKE_KEYS) || typeof it.sourceId !== "string" || !SOURCE.test(it.sourceId) || ids.has(it.sourceId)) {
      p.push("CASE_INTAKE");
      continue;
    }
    ids.add(it.sourceId);
    const a = snap.assets.find((x: any) => isPlainObject(x) && x.id === it.sourceId);
    const e = reg.sources.find((x: any) => isPlainObject(x) && x.sourceId === it.sourceId);
    if (!isPlainObject(a) || !isPlainObject(a.content) || !isPlainObject(e) || !isPlainObject(e.textFields) || !Array.isArray(e.status) || e.status.length === 0) {
      p.push("CASE_SOURCE_ABSENT");
      continue;
    }
    for (const f of [it.recordTypeField, it.statusField]) if (typeof f !== "string" || !FIELD.test(f) || typeof a.content[f] !== "string") p.push("CASE_INTAKE_FIELD");
    for (const [f, v] of Object.entries(a.content)) {
      if (!Object.hasOwn(e.textFields, f)) p.push("CASE_FIELD_UNDECLARED");
      else if (typeof v !== "string") p.push("CASE_FIELD_TYPE");
    }
    for (const [f, r] of Object.entries(e.textFields)) {
      if (!has(TEXT_RIGHTS, r)) p.push("CASE_FIELD_RIGHTS");
      if (!Object.hasOwn(a.content, f)) p.push("CASE_FIELD_ABSENT");
    }
    if (!e.status.every((x: unknown) => has(["DEMO_OWNED", "REVOKED", "RESTRICTED"], x))) p.push("CASE_RIGHTS_STATUS");
  }
  const ch = c.change;
  if (!sameKeys(ch, CHANGE_KEYS)) p.push("CASE_CHANGE");
  else {
    const a = snap.assets.find((x: any) => isPlainObject(x) && x.id === ch.sourceId);
    if (!ids.has(ch.sourceId) || typeof ch.field !== "string" || !FIELD.test(ch.field) || !isPlainObject(a?.content) || a.content[ch.field] !== ch.original) p.push("CASE_CHANGE_TARGET");
    if (!safe(ch.original) || !safe(ch.changed) || ch.original === ch.changed) p.push("CASE_CHANGE_VALUE");
    const parsed = parseJsonText(typeof t.specV1Text === "string" ? t.specV1Text : "");
    const claims = parsed.issues.length === 0 && isPlainObject(parsed.value) && Array.isArray(parsed.value.claims) ? parsed.value.claims : [];
    const claim = claims.find((x: any) => isPlainObject(x) && x.id === ch.claimId);
    if (!isPlainObject(claim) || claim.sourceId !== ch.sourceId || !isPlainObject(claim.locator) || claim.locator.field !== ch.field) p.push("CASE_CHANGE_CLAIM");
  }
  if (!ids.has(c.rightsSourceId)) p.push("CASE_RIGHTS_TARGET");
  return [...new Set(p)];
}

/** Whether an editorial source reference may cite this source field: an intake source and a demo-owned declared field. */
function citable(t: DemoTrusted, sourceId: unknown, field: unknown): boolean {
  if (typeof sourceId !== "string" || typeof field !== "string" || !t.case.intake.some((x) => x.sourceId === sourceId)) return false;
  const e = (t.base.register as any).sources.find((x: any) => x.sourceId === sourceId);
  const a = (t.base.snapshot as any).assets.find((x: any) => x.id === sourceId);
  return e !== undefined && a !== undefined && Object.hasOwn(e.textFields, field) && e.textFields[field] === "DEMO_OWNED" && typeof a.content[field] === "string";
}

/** Closed-shape check of the case's trusted editorial template (system data can be wrong too). */
function editorialProblems(t: DemoTrusted): string[] {
  const ed = t.editorial;
  const p: string[] = [];
  if (!isPlainObject(ed) || ed.editorialVersion !== EDITORIAL_POLICY_VERSION || !Array.isArray(ed.questions) || !Array.isArray(ed.sourceRefs)) return ["EDITORIAL_INVALID"];
  if (ed.language !== "ko") p.push("EDITORIAL_LANGUAGE_NOT_KO");
  if (JSON.stringify(ed.questions.map((q) => q.questionId)) !== JSON.stringify(QUESTION_IDS)) p.push("EDITORIAL_INVALID");
  const refIds = ed.sourceRefs.map((r) => (isPlainObject(r) ? r.sourceRefId : null));
  if (!ed.sourceRefs.every((r) => isPlainObject(r) && typeof r.sourceRefId === "string" && SOURCE_REF_ID.test(r.sourceRefId) && safe(r.label) && citable(t, r.sourceId, r.field))
    || new Set(refIds).size !== refIds.length) p.push("EDITORIAL_INVALID");
  const declared = (r: unknown): boolean => typeof r === "string" && refIds.includes(r);
  for (const q of ed.questions) {
    if (!isPlainObject(q) || !safe(q.text) || !Array.isArray(q.sourceRefIds) || !Array.isArray(q.dependsOn) || !Array.isArray(q.options)
      || !q.sourceRefIds.every(declared) || !q.dependsOn.every((r) => q.sourceRefIds.includes(r))) {
      p.push("EDITORIAL_INVALID");
      continue;
    }
    if (!q.options.every((o) => has(CHOICE_IDS, o.choiceId) && o.choiceId.startsWith(q.questionId) && has(STANCES, o.stance) && typeof o.template === "string")) p.push("EDITORIAL_INVALID");
  }
  if (!safe(ed.learningGoal)) p.push("EDITORIAL_INVALID");
  return [...new Set(p)];
}

/** Drafts for the editorial screen, bound to the current trusted source values. Withheld while rights are not owned. */
function draftsFor(t: DemoTrusted, s: DemoState, snapshot: any, register: any): Draft[] | null {
  const ed = t.editorial;
  if (currentRights(s) !== "DEMO_OWNED") return null;
  const value = (ref: string): string | null => {
    const r = ed.sourceRefs.find((x) => x.sourceRefId === ref);
    const e = r === undefined ? undefined : register.sources.find((x: any) => x.sourceId === r.sourceId);
    const a = r === undefined ? undefined : snapshot.assets.find((x: any) => x.id === r.sourceId);
    const v = r === undefined ? undefined : a?.content[r.field];
    const owned = e !== undefined && last(e.status) === "DEMO_OWNED" && e.textFields[r?.field ?? ""] === "DEMO_OWNED";
    return owned && typeof v === "string" ? v : null;
  };
  const drafts: Draft[] = [];
  for (const q of ed.questions) {
    const refs = q.sourceRefIds.map((ref) => ({ ref, v: value(ref), def: ed.sourceRefs.find((x) => x.sourceRefId === ref) }));
    if (refs.some((r) => r.v === null || r.def === undefined)) return null;
    const fill = (tpl: string) => tpl.replace(/\{(ref-[a-z0-9-]+)\}/g, (_m, ref: string) => value(ref) ?? "");
    const options = q.options.map((o) => ({ choiceId: o.choiceId, stance: o.stance, text: fill(o.template) }));
    const sourceRefs = refs.map((r) => ({ sourceRefId: r.ref, label: r.def?.label as string, field: r.def?.field as string, quote: r.v as string, quoteSha256: sha256Hex(r.v as string) }));
    drafts.push({
      questionId: q.questionId, language: ed.language, text: q.text, options, sourceRefs,
      textSha256: sha256Hex(q.text), choiceSetSha256: canonicalSha256(options),
      sourceRefsSha256: canonicalSha256(refs.map((r) => ({ sourceRefId: r.ref, sourceId: r.def?.sourceId, field: r.def?.field, quoteSha256: sha256Hex(r.v as string) }))),
    });
  }
  return drafts;
}

function bindingFor(t: DemoTrusted, d: Draft, out: VisitorOutput): Binding {
  const q = t.editorial.questions.find((x) => x.questionId === d.questionId);
  const dependsOn = (q?.dependsOn ?? []).map((ref) => {
    const r = t.editorial.sourceRefs.find((x) => x.sourceRefId === ref);
    return { sourceId: r?.sourceId, field: r?.field };
  });
  return {
    questionId: d.questionId, exactTextSha256: d.textSha256, choiceSetSha256: d.choiceSetSha256, sourceRefsSha256: d.sourceRefsSha256,
    sourceSnapshotSha256: out.bindings.snapshotSha256 as string, rightsSnapshotSha256: out.bindings.registerSha256 as string,
    specSha256: out.bindings.specSha256 as string, adapterOutputDigest: out.outputDigest, outputPolicyVersion: POLICY_VERSION,
    editorialPolicyVersion: EDITORIAL_POLICY_VERSION, language: d.language, learningGoalDigest: sha256Hex(t.editorial.learningGoal),
    dependencyDigest: canonicalSha256({ questionId: d.questionId, dependsOn, closure: CLOSURE }),
  };
}

function issueReceipt(b: Binding, reviewId: string, createdFor: string): Receipt {
  const body = {
    receiptVersion: RECEIPT_VERSION, mode: "DEMO_SIMULATION" as const, reviewAction: "DEMO_MARK_REVIEWED" as const, reviewId, ...b,
    createdForScenario: createdFor, demoOnly: true as const, humanReviewed: false as const, publishable: false as const, historicalTruthVerified: false as const,
  };
  return { ...body, receiptDigest: canonicalSha256(body) } as Receipt;
}

/**
 * Verify one receipt against the binding computed now and the scenario token of the case it was issued for. Hashes prove
 * integrity of what was reviewed, not identity.
 */
export function verifyReceipt(r: unknown, expected: Binding | null, createdFor: string): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!isPlainObject(r) || Object.keys(r).length !== RECEIPT_KEYS.length || !RECEIPT_KEYS.every((k) => Object.hasOwn(r, k))) return { ok: false, reasons: ["RECEIPT_SHAPE"] };
  if (r.receiptVersion !== RECEIPT_VERSION || r.mode !== "DEMO_SIMULATION" || r.reviewAction !== "DEMO_MARK_REVIEWED" || r.createdForScenario !== createdFor
    || r.demoOnly !== true || r.humanReviewed !== false || r.publishable !== false || r.historicalTruthVerified !== false) reasons.push("RECEIPT_SHAPE");
  const { receiptDigest, ...body } = r;
  if (typeof receiptDigest !== "string" || canonicalSha256(body) !== receiptDigest) reasons.push("RECEIPT_DIGEST_INVALID");
  if (expected === null) reasons.push("BINDING_UNAVAILABLE");
  else for (const [k, code] of Object.entries(BINDING_REASONS)) if (r[k] !== expected[k as keyof Binding]) reasons.push(code);
  const unique = [...new Set(reasons)];
  return { ok: unique.length === 0, reasons: unique };
}

export interface Evaluation {
  b5: Chain; model: Chain; drafts: Draft[] | null; draftsDigest: string | null;
  receiptChecks: Record<string, { ok: boolean; reasons: string[] }>;
  gate: { ok: boolean; reasons: string[] }; views: QuestionView[]; reviewStatus: string;
}

/** Evaluate the whole demo state: genuine chain, drafts, receipt checks and the question-view gate. */
export function evaluateDemo(t: DemoTrusted, s: DemoState): Evaluation {
  const snapshot = snapshotFor(t, s.variant);
  const register = registerFor(t, s);
  const b5 = chain(t, specTextFor(t, s.prepared.variant), snapshot, register);
  const model = chain(t, t.demoSpecText, snapshot, register);
  // A case that does not pass its own closed check never shows drafts or questions (ADR-0012).
  const caseInvalid = caseProblems(t).length > 0;
  const edProblems = editorialProblems(t);
  const drafts = caseInvalid || edProblems.includes("EDITORIAL_INVALID") ? null : draftsFor(t, s, snapshot, register);
  const draftsDigest = drafts === null ? null
    : canonicalSha256({ editorialPolicyVersion: EDITORIAL_POLICY_VERSION, fixtureId: t.editorial.fixtureId, language: t.editorial.language, learningGoal: t.editorial.learningGoal, drafts });
  const receiptChecks: Record<string, { ok: boolean; reasons: string[] }> = {};
  for (const rc of s.receipts) {
    const d = drafts?.find((x) => x.questionId === rc.questionId);
    receiptChecks[rc.questionId] = verifyReceipt(rc, d === undefined ? null : bindingFor(t, d, b5.output), t.case.createdForScenario);
  }
  const reasons: string[] = caseInvalid ? ["CASE_INVALID", ...edProblems] : [...edProblems];
  if (drafts === null) reasons.push("DRAFTS_WITHHELD");
  if (b5.output.kind !== "DEMO_PREVIEW") reasons.push("B5_NOT_PREVIEW");
  if (b5.problems.length > 0) reasons.push("B5_GUARD_FAILED");
  // Source witnesses: every evidence card must be an exact B5.2 safe quote equal to the reviewed draft value.
  const witness = new Map<string, { quote: string; quoteSha256: string }>();
  if (b5.output.kind === "DEMO_PREVIEW") {
    for (const b of b5.output.blocks as any[]) {
      if (b.kind === "comparison-row") {
        for (const side of ["left", "right"]) if (b.binding[side] !== null) witness.set(`${b.binding[side].sourceId}|${b.binding[side].field}`, { quote: b.display[side], quoteSha256: b.binding[side].quoteSha256 });
      } else if (b.kind === "source-quote") witness.set(`${b.binding.sourceId}|${b.binding.field}`, { quote: b.display.quote, quoteSha256: b.binding.quoteSha256 });
    }
  }
  for (const d of drafts ?? []) {
    for (const sr of d.sourceRefs) {
      const def = t.editorial.sourceRefs.find((x) => x.sourceRefId === sr.sourceRefId);
      const w = witness.get(`${def?.sourceId}|${sr.field}`);
      if (w === undefined) reasons.push("SOURCE_WITNESS_ABSENT");
      else if (w.quote !== sr.quote || w.quoteSha256 !== sr.quoteSha256) reasons.push("SOURCE_WITNESS_MISMATCH");
    }
    if (![d.text, ...d.options.map((o) => o.text), ...d.sourceRefs.map((r) => r.label)].every(safe)) reasons.push("EDITORIAL_UNSAFE_TEXT");
  }
  if (s.receipts.length === 0) reasons.push("REVIEW_PENDING");
  else if (s.receipts.length !== QUESTION_IDS.length || Object.values(receiptChecks).some((c) => !c.ok)) reasons.push("RECEIPT_STALE");
  const unique = [...new Set(reasons)];
  const gateOk = unique.length === 0;
  const views: QuestionView[] = !gateOk || drafts === null ? [] : drafts.map((d) => ({
    kind: "DEMO_REVIEWED_QUESTION", viewVersion: VIEW_VERSION, questionId: d.questionId, trustedEditorialText: d.text, language: d.language,
    options: d.options.map((o) => ({ ...o })), sourceRefs: d.sourceRefs.map((r) => ({ ...r })),
    receiptDigest: (s.receipts.find((r) => r.questionId === d.questionId) as Receipt).receiptDigest, demoOnly: true, policyVersion: EDITORIAL_POLICY_VERSION,
  }));
  const allOk = s.receipts.length === QUESTION_IDS.length && Object.values(receiptChecks).every((c) => c.ok);
  const reviewStatus = currentRights(s) !== "DEMO_OWNED" ? "BLOCKED" : s.receipts.length === 0 ? "PENDING" : gateOk ? "CURRENT" : allOk ? "WITHHELD" : "STALE";
  return { b5, model, drafts, draftsDigest, receiptChecks, gate: { ok: gateOk, reasons: unique }, views, reviewStatus };
}

type Result = { status: number; error?: string; state: DemoState; ack?: string };
const SHAPES: Record<string, readonly string[]> = {
  DEMO_MARK_REVIEWED: ["action", "draftsDigest"],
  VISITOR_SELECT_EVIDENCE: ["action", "questionId", "choiceId", "sourceRefId", "receiptDigest"],
};

/** Apply one allowlisted demo action to one case. 400: malformed or unknown request; 409: valid request that no longer matches state. */
export function demoAction(t: DemoTrusted, s: DemoState, req: unknown): Result {
  const bad = (error: string): Result => ({ status: 400, error, state: s });
  const conflict = (error: string): Result => ({ status: 409, error, state: s });
  if (!isPlainObject(req) || !has(ACTIONS, req.action)) return bad("UNKNOWN_ACTION");
  const shape = SHAPES[req.action] ?? ["action"];
  if (Object.keys(req).length !== shape.length || !shape.every((k) => Object.hasOwn(req, k))) return bad("UNEXPECTED_FIELDS");
  const next = (patch: Partial<DemoState>): DemoState => ({ ...s, ...patch, stateVersion: s.stateVersion + 1 });
  switch (req.action) {
    case "STATE":
      return { status: 200, state: s };
    case "RESET":
      return { status: 200, state: { ...initialDemoState(s.stateVersion + 1), lastChange: { kind: "RESET", contentChanged: false } } };
    case "DEMO_MARK_REVIEWED": {
      if (typeof req.draftsDigest !== "string" || !HEX64.test(req.draftsDigest)) return bad("BAD_DIGEST");
      if (currentRights(s) !== "DEMO_OWNED") return conflict("REVIEW_REFUSED_RIGHTS_REVOKED");
      const e = evaluateDemo(t, s);
      if (e.drafts === null || req.draftsDigest !== e.draftsDigest) return conflict("STALE_DRAFT");
      // The demo review prepares the experience for the current source version and a fresh rights history.
      const prepared: DemoState = { ...s, prepared: { variant: s.variant }, rightsSincePrep: ["DEMO_OWNED"], receipts: [] };
      const e2 = evaluateDemo(t, prepared);
      const blocking = e2.gate.reasons.filter((r) => r !== "REVIEW_PENDING");
      if (blocking.length > 0 || e2.drafts === null) return conflict(`REVIEW_REFUSED_${blocking[0] ?? "DRAFTS_WITHHELD"}`);
      const n = s.reviewCounter + 1;
      const receipts = e2.drafts.map((d) => issueReceipt(bindingFor(t, d, e2.b5.output), `demo-review-${n}`, t.case.createdForScenario));
      return { status: 200, state: { ...next({}), prepared: prepared.prepared, rightsSincePrep: prepared.rightsSincePrep, receipts, choices: [], reviewCounter: n,
        lastChange: { kind: "REVIEW", contentChanged: false } } };
    }
    case "VISITOR_SELECT_EVIDENCE": {
      const refIds = Array.isArray(t.editorial.sourceRefs) ? t.editorial.sourceRefs.map((r) => r.sourceRefId) : [];
      if (!has(QUESTION_IDS, req.questionId) || !has(CHOICE_IDS, req.choiceId) || !has(refIds, req.sourceRefId)) return bad("UNKNOWN_ENUM");
      if (typeof req.receiptDigest !== "string" || !HEX64.test(req.receiptDigest)) return bad("BAD_DIGEST");
      const e = evaluateDemo(t, s);
      const view = e.views.find((x) => x.questionId === req.questionId);
      if (view === undefined) return conflict("QUESTIONS_WITHHELD");
      if (!view.options.some((o) => o.choiceId === req.choiceId)) return bad("OPTION_NOT_IN_QUESTION");
      const ref = view.sourceRefs.find((x) => x.sourceRefId === req.sourceRefId);
      if (ref === undefined) return bad("SOURCE_NOT_IN_QUESTION");
      if (req.receiptDigest !== view.receiptDigest) return conflict("STALE_RECEIPT");
      const event: ChoiceEvent = { eventId: `ev-${s.eventCounter + 1}`, questionId: req.questionId, choiceId: req.choiceId, sourceRefId: req.sourceRefId,
        fieldDigest: ref.quoteSha256, receiptDigest: req.receiptDigest };
      const choices = [...s.choices.filter((c) => c.questionId !== req.questionId), event].sort((a, b) => (a.questionId < b.questionId ? -1 : 1));
      return { status: 200, state: next({ choices, eventCounter: s.eventCounter + 1, lastChange: { kind: "CHOICE", contentChanged: false } }), ack: DEMO_COPY.ack };
    }
    case "SET_LEDGER_IN_SERVICE":
    case "SET_LEDGER_NOT_RECORDED": {
      // Legacy protocol names (ADR-0012): write the case's declared changed value, or its declared original value.
      const v: Variant = req.action === "SET_LEDGER_IN_SERVICE" ? "CHANGED" : "ORIGINAL";
      if (v === s.variant) return { status: 200, state: next({ lastChange: { kind: "NO_OP", contentChanged: false } }) };
      return { status: 200, state: next({ variant: v, choices: [], lastChange: { kind: "SOURCE_FIELD", contentChanged: true } }) };
    }
    case "NO_OP_REWRITE":
      // Rewrites the current value with identical bytes: the snapshot digest cannot move.
      return { status: 200, state: next({ lastChange: { kind: "NO_OP", contentChanged: false } }) };
    case "REVOKE_RIGHTS":
    case "RESTORE_RIGHTS": {
      const target = req.action === "REVOKE_RIGHTS" ? "REVOKED" : "DEMO_OWNED";
      if (currentRights(s) === target) return { status: 200, state: next({ lastChange: { kind: "NO_OP", contentChanged: false } }) };
      if (s.rightsSincePrep.length >= 15) return conflict("HISTORY_LIMIT");
      return { status: 200, state: next({ rightsLog: [...s.rightsLog, target], rightsSincePrep: [...s.rightsSincePrep, target], choices: [],
        lastChange: { kind: "RIGHTS", contentChanged: true } }) };
    }
  }
  return bad("UNKNOWN_ACTION");
}

const blocksOf = (c: Chain) => c.output.kind !== "DEMO_PREVIEW" || c.problems.length > 0 ? [] : c.output.blocks.map((b: any) => ({
  kind: b.kind, display: { ...b.display }, evidence: "evidence" in b ? b.evidence : null, digest: b.digest,
}));
/** Claim locators of the prepared experience spec that cite one source field (ids and offsets only, no text). */
function locatorsOf(spec: unknown, sourceId: string, field: string): { claimId: string; start: number; end: number }[] {
  const claims = isPlainObject(spec) && Array.isArray(spec.claims) ? spec.claims : [];
  return claims.filter((c: any) => isPlainObject(c) && c.sourceId === sourceId && isPlainObject(c.locator) && c.locator.field === field)
    .map((c: any) => ({ claimId: c.id, start: c.locator.start, end: c.locator.end }));
}
/**
 * Intake cards: the record type and status value only while the source's rights are currently owned demo rights; the
 * declared fields, their text-rights class and the claim locators that cite them (names and offsets, never values).
 */
function intake(t: DemoTrusted, s: DemoState, c: Chain) {
  const target = t.case.rightsSourceId;
  return t.case.intake.map(({ sourceId, recordTypeField, statusField }) => {
    const a = c.snapshot.assets.find((x: any) => x.id === sourceId);
    const e = c.register.sources.find((x: any) => x.sourceId === sourceId);
    const owned = last(e.status) === "DEMO_OWNED" && (sourceId !== target || currentRights(s) === "DEMO_OWNED");
    const shown = (f: string) => (owned && e.textFields[f] === "DEMO_OWNED" && typeof a.content[f] === "string" && unsafeTextReason(a.content[f]) === null ? a.content[f] : null);
    return { sourceId, label: e.label, recordType: shown(recordTypeField), statusField, statusValue: shown(statusField), assetSha256: a.sha256,
      rights: sourceId === target ? currentRights(s) : last(e.status), rightsLog: sourceId === target ? [...s.rightsLog] : [...e.status],
      fields: Object.keys(e.textFields).map((field) => ({ field, rights: e.textFields[field], locators: locatorsOf(c.spec, sourceId, field) })) };
  });
}
const sourceLabel = (t: DemoTrusted, id: string): string => (t.base.register as any).sources.find((x: any) => x.sourceId === id)?.label ?? id;
const isHeld = (s: DemoState): boolean => s.rightsSincePrep.includes("REVOKED");
export interface CaseListEntry { caseId: string; title: string; active: boolean; rightsHeld: boolean }

/** The browser payload: typed views only, model text never; `responseDigest` covers everything else. */
export function demoView(t: DemoTrusted, s: DemoState, ack?: string, caseList?: CaseListEntry[]): Record<string, unknown> {
  const e = evaluateDemo(t, s);
  const base = evaluateDemo(t, initialDemoState()).b5;
  const answered = new Set(s.choices.map((c) => c.questionId));
  const body = {
    apiVersion: DEMO_API_VERSION, editorialPolicyVersion: EDITORIAL_POLICY_VERSION, receiptVersion: RECEIPT_VERSION, viewVersion: VIEW_VERSION,
    stateVersion: s.stateVersion, mode: "DEMO_SIMULATION", editorialMode: "DEMO_EDITORIAL_REVIEW",
    demoOnly: true, humanReviewed: false, publishable: false, historicalTruthVerified: false, editorialBanner: DEMO_COPY.editorialBanner,
    // D2-V1B (ADR-0012): which trusted case this is, as trusted catalog copy and register labels; no record value.
    case: { caseId: t.case.caseId, title: t.case.title, intro: t.case.intro, authorship: t.case.authorship, createdForScenario: t.case.createdForScenario,
      changeTarget: { sourceLabel: sourceLabel(t, t.case.change.sourceId), field: t.case.change.field }, rightsTarget: { sourceLabel: sourceLabel(t, t.case.rightsSourceId) } },
    cases: caseList ?? [{ caseId: t.case.caseId, title: t.case.title, active: true, rightsHeld: isHeld(s) }],
    review: { status: e.reviewStatus, reviewId: s.receipts[0]?.reviewId ?? null, receiptChecks: e.receiptChecks, gateReasons: e.gate.reasons },
    drafts: e.drafts ?? [], draftsDigest: e.draftsDigest, receipts: s.receipts, questions: e.views, choices: s.choices,
    ack: ack ?? null,
    completion: e.views.length === QUESTION_IDS.length && QUESTION_IDS.every((q) => answered.has(q)) ? DEMO_COPY.completion : null,
    lastChange: s.lastChange,
    b5: { kind: e.b5.output.kind, blocks: blocksOf(e.b5), codes: e.b5.output.codes, pendingSinks: e.b5.output.pending.map((p) => p.sink),
      outputDigest: e.b5.output.outputDigest, sourceDigest: e.b5.output.sourceDigest, snapshotSha256: e.b5.output.bindings.snapshotSha256,
      registerSha256: e.b5.output.bindings.registerSha256, specSha256: e.b5.output.bindings.specSha256, b2Verdict: e.b5.b2Verdict,
      b4RecordSha256: e.b5.b4RecordSha256, guardFailures: e.b5.problems },
    modelDraft: { kind: e.model.output.kind, blocks: e.model.output.blocks.length, pending: e.model.output.pending.length },
    sources: intake(t, s, e.b5),
    before: { snapshotSha256: base.output.bindings.snapshotSha256, sourceDigest: base.output.sourceDigest, b5OutputDigest: base.output.outputDigest },
    trace: e.views.map((v) => {
      const c = s.choices.find((x) => x.questionId === v.questionId);
      return { questionId: v.questionId, sourceRefIds: v.sourceRefs.map((r) => r.sourceRefId), exactTextSha256: sha256Hex(v.trustedEditorialText),
        reviewId: s.receipts[0]?.reviewId ?? null, receiptStatus: "CURRENT", choiceId: c?.choiceId ?? null, selectedSourceRefId: c?.sourceRefId ?? null,
        fieldDigest: c?.fieldDigest ?? null };
    }),
  };
  return { ...body, responseDigest: canonicalSha256(body) };
}

// ---------- D2-V1B (ADR-0012): one demo session over several data-only cases ----------

/** Every trusted case the server loaded, in catalog order. */
export interface DemoCatalog { defaultCaseId: string; order: string[]; cases: Record<string, DemoTrusted> }
/** One in-memory state per case; only the active case answers. Switching never erases another case's state. */
export interface DemoSession { active: string; states: Record<string, DemoState> }

export function initialSession(cat: DemoCatalog): DemoSession {
  return { active: cat.defaultCaseId, states: Object.fromEntries(cat.order.map((id) => [id, initialDemoState()])) };
}
export const activeState = (s: DemoSession): DemoState => s.states[s.active];
/** The rights hold of ADR-0010 over the whole session: any case whose rights are revoked or restored without a new review. */
export const sessionHeld = (s: DemoSession): boolean => Object.values(s.states).some(isHeld);

/**
 * Apply one request to the session. SELECT_CASE {action, caseId} makes another catalog case active with its own kept state
 * and the next state version (versions only grow, so the stale-answer fence keeps working across switches). Every other
 * request is the unchanged per-case demoAction on the active case.
 */
export function sessionAction(cat: DemoCatalog, s: DemoSession, req: unknown): { status: number; error?: string; session: DemoSession; ack?: string } {
  if (isPlainObject(req) && req.action === "SELECT_CASE") {
    if (Object.keys(req).length !== 2 || !Object.hasOwn(req, "caseId")) return { status: 400, error: "UNEXPECTED_FIELDS", session: s };
    const id = req.caseId;
    if (typeof id !== "string" || !CASE_ID.test(id) || !cat.order.includes(id) || !Object.hasOwn(cat.cases, id) || !Object.hasOwn(s.states, id)) {
      return { status: 400, error: "UNKNOWN_CASE", session: s };
    }
    const nextState: DemoState = { ...s.states[id], stateVersion: activeState(s).stateVersion + 1, lastChange: { kind: "CASE", contentChanged: id !== s.active } };
    return { status: 200, session: { active: id, states: { ...s.states, [id]: nextState } } };
  }
  const r = demoAction(cat.cases[s.active], activeState(s), req);
  return { status: r.status, error: r.error, ack: r.ack, session: r.status === 200 ? { active: s.active, states: { ...s.states, [s.active]: r.state } } : s };
}

/** The browser payload of the active case, with the case list (titles and hold flags only). */
export function sessionView(cat: DemoCatalog, s: DemoSession, ack?: string): Record<string, unknown> {
  const list = cat.order.map((id) => ({ caseId: id, title: cat.cases[id].case.title, active: id === s.active, rightsHeld: isHeld(s.states[id]) }));
  return demoView(cat.cases[s.active], activeState(s), ack, list);
}
