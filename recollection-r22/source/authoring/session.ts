// R2.2 authoring adapter: one authoring session (ADR-0015). Pure state transitions plus evaluation through the genuine
// B1 -> B5.2 chain. Model questions stay NEEDS_REVIEW until an explicit DEMO_ONLY review creates AuthoringReceipt v0.1
// records that bind the exact wording, options, evidence, whole-case source snapshot, rights register, quote spec and
// B5.2 output. Any change to any of them makes every receipt stale (whole-experience invalidation, as in D2-V1A).
// A revocation hides the record, the draft wording and the visitor experience; a restore needs a new review.
import { canonicalSha256, sha256Hex } from "../src/contract/jcs.ts";
import { buildRegister, buildSnapshot, draftSpecText, QUOTE_SCRIPT, DRAFT_SCRIPT, quoteSpecText, runChain, sourceIdOf } from "./bridge.ts";
import type { ChainRun, Span } from "./bridge.ts";
import { AUTHORING_VERSION, DOC_IDS, LIMITS, RECEIPT_VERSION, VIEW_VERSION } from "./contract.ts";
import type { DocId, DraftQuestion, GeneratedDraftV1, RightsStatus, SourceRecord } from "./contract.ts";
import { locateQuote, recordProblems, sourceSetSha256, wordingProblem } from "./grounding.ts";

export interface Receipt {
  receiptVersion: string; mode: "DEMO_SIMULATION"; reviewAction: "DEMO_MARK_REVIEWED"; reviewId: string; questionId: string;
  exactTextSha256: string; optionsSha256: string; evidenceSha256: string; sourceSnapshotSha256: string; registerSha256: string;
  quoteSpecSha256: string; visitorOutputDigest: string; draftSha256: string; generator: string;
  demoOnly: true; authenticatedReviewer: false; publishable: false; historicalTruthVerified: false; receiptDigest: string;
}
export interface Choice { questionId: string; choiceId: string; evidenceId: string; receiptDigest: string }
export interface AuthoringState {
  language: "ko" | "en";
  records: SourceRecord[];
  rights: Record<DocId, RightsStatus>;
  /** Rights history since the last preparation (generation or review): the B5.2 register status, so a restore stays held. */
  rightsSincePrep: Record<DocId, RightsStatus[]>;
  baselineSnapshotSha256: string;
  draft: GeneratedDraftV1 | null;
  /** The reviewer's working copy of the grounded questions (wording may be edited; evidence may not). */
  edited: DraftQuestion[] | null;
  receipts: Receipt[];
  reviewSeq: number;
  choices: Choice[];
  stateVersion: number;
  lastChange: string;
}
export type Status = "NO_DRAFT" | "HOLD" | "NEEDS_REVIEW" | "CURRENT" | "STALE" | "BLOCKED";

const clone = <T>(v: T): T => structuredClone(v);
const snapshotSha = (records: SourceRecord[]) => canonicalSha256(buildSnapshot(records));

export function initialState(records: SourceRecord[], language: "ko" | "en" = "ko"): AuthoringState {
  return { language, records: clone(records), rights: { "doc-a": "DEMO_OWNED", "doc-b": "DEMO_OWNED" }, rightsSincePrep: { "doc-a": ["DEMO_OWNED"], "doc-b": ["DEMO_OWNED"] },
    baselineSnapshotSha256: snapshotSha(records), draft: null, edited: null, receipts: [], reviewSeq: 0, choices: [], stateVersion: 0, lastChange: "NONE" };
}

export interface Evaluation {
  status: Status; reasons: string[]; spans: Span[]; broken: { evidenceId: string; code: string }[];
  quote: ChainRun | null; draftChain: ChainRun | null; receiptChecks: Record<string, { ok: boolean; reasons: string[] }>;
}

function locate(state: AuthoringState): { spans: Span[]; broken: Evaluation["broken"] } {
  const spans: Span[] = [];
  const broken: Evaluation["broken"] = [];
  for (const q of state.edited ?? []) for (const e of q.evidence) {
    const at = locateQuote(state.records, e.docId, e.quote);
    if (!at.ok) broken.push({ evidenceId: e.evidenceId, code: at.code });
    else if (!spans.some((s) => s.docId === e.docId && s.field === at.field && s.start === at.start && s.end === at.end)) {
      spans.push({ key: e.evidenceId.toLowerCase(), docId: e.docId, field: at.field, start: at.start, end: at.end, quote: e.quote });
    }
  }
  return { spans, broken };
}
const keyOfSpan = (spans: Span[], q: DraftQuestion, evidenceId: string): Span | undefined => {
  const e = q.evidence.find((x) => x.evidenceId === evidenceId);
  return e === undefined ? undefined : spans.find((s) => s.docId === e.docId && s.quote === e.quote);
};

function chains(state: AuthoringState, spans: Span[]): { quote: ChainRun | null; draftChain: ChainRun | null } {
  if (spans.length === 0 || state.edited === null) return { quote: null, draftChain: null };
  const snapshot = buildSnapshot(state.records);
  const register = buildRegister(state.records, state.rightsSincePrep, state.language, state.baselineSnapshotSha256);
  const quote = runChain(quoteSpecText(state.records, spans.slice(0, 8), state.language), snapshot, register, QUOTE_SCRIPT, state.language);
  const draftChain = runChain(draftSpecText(state.records, spans.slice(0, 8), state.language, state.edited), snapshot, register, DRAFT_SCRIPT, state.language);
  return { quote, draftChain };
}

function expectedReceipt(state: AuthoringState, q: DraftQuestion, quote: ChainRun, reviewId: string): Omit<Receipt, "receiptDigest"> {
  return {
    receiptVersion: RECEIPT_VERSION, mode: "DEMO_SIMULATION", reviewAction: "DEMO_MARK_REVIEWED", reviewId, questionId: q.questionId,
    exactTextSha256: sha256Hex(q.text),
    optionsSha256: canonicalSha256(q.options.map((o) => ({ choiceId: o.choiceId, stance: o.stance, text: o.text, evidenceId: o.evidenceId }))),
    evidenceSha256: canonicalSha256(q.evidence.map((e) => ({ evidenceId: e.evidenceId, docId: e.docId, quoteSha256: e.quoteSha256 }))),
    sourceSnapshotSha256: String(quote.output.bindings.snapshotSha256), registerSha256: String(quote.output.bindings.registerSha256),
    quoteSpecSha256: String(quote.output.bindings.specSha256), visitorOutputDigest: quote.output.outputDigest,
    draftSha256: canonicalSha256(state.draft), generator: `${state.draft?.provider.kind}:${state.draft?.provider.model}`,
    demoOnly: true, authenticatedReviewer: false, publishable: false, historicalTruthVerified: false,
  };
}
const REASON: Record<string, string> = {
  exactTextSha256: "TEXT_CHANGED", optionsSha256: "OPTIONS_CHANGED", evidenceSha256: "EVIDENCE_CHANGED", sourceSnapshotSha256: "SOURCE_CHANGED",
  registerSha256: "RIGHTS_CHANGED", quoteSpecSha256: "SPEC_CHANGED", visitorOutputDigest: "OUTPUT_CHANGED", draftSha256: "DRAFT_CHANGED",
};

export function evaluate(state: AuthoringState): Evaluation {
  const { spans, broken } = locate(state);
  const { quote, draftChain } = chains(state, spans);
  const receiptChecks: Evaluation["receiptChecks"] = {};
  const reasons: string[] = [];
  let status: Status;
  if (state.draft === null) status = "NO_DRAFT";
  // A withdrawal outranks every workflow state, a held draft included. The hold reasons are codes only and still explain it.
  else if (DOC_IDS.some((d) => state.rights[d] === "REVOKED")) {
    status = "BLOCKED";
    reasons.push("RIGHTS_REVOKED");
    if (state.draft.status === "HOLD") reasons.push(...state.draft.holdReasons);
    for (const r of state.receipts) receiptChecks[r.questionId] = { ok: false, reasons: ["BINDING_UNAVAILABLE"] };
  }
  else if (state.draft.status === "HOLD") { status = "HOLD"; reasons.push(...state.draft.holdReasons); }
  else {
    if (broken.length > 0) reasons.push(...new Set(broken.map((b) => `EVIDENCE_${b.code}`)));
    for (const r of state.receipts) {
      const q = state.edited?.find((x) => x.questionId === r.questionId);
      const why: string[] = [];
      if (q === undefined || quote === null) why.push("BINDING_UNAVAILABLE");
      else {
        const exp = expectedReceipt(state, q, quote, r.reviewId);
        for (const k of Object.keys(REASON)) if ((exp as Record<string, unknown>)[k] !== (r as unknown as Record<string, unknown>)[k]) why.push(REASON[k]);
        if (canonicalSha256(exp) !== r.receiptDigest) why.push("RECEIPT_DIGEST");
      }
      receiptChecks[r.questionId] = { ok: why.length === 0, reasons: [...new Set(why)] };
    }
    const allOk = state.receipts.length === (state.edited?.length ?? -1) && Object.values(receiptChecks).every((c) => c.ok);
    if (quote !== null && quote.output.kind !== "DEMO_PREVIEW") reasons.push(...quote.output.codes.map((c) => `B5_${c}`));
    if (quote !== null && quote.chainProblems.length > 0) reasons.push(...quote.chainProblems);
    if (state.receipts.length === 0) status = broken.length > 0 ? "STALE" : "NEEDS_REVIEW";
    else if (allOk && broken.length === 0 && quote !== null && quote.output.kind === "DEMO_PREVIEW" && quote.chainProblems.length === 0) status = "CURRENT";
    else { status = "STALE"; reasons.push("RECEIPT_STALE", ...Object.values(receiptChecks).flatMap((c) => c.reasons)); }
  }
  return { status, reasons: [...new Set(reasons)], spans, broken, quote, draftChain, receiptChecks };
}

export type Result = { ok: true; state: AuthoringState } | { ok: false; code: string };
const bump = (s: AuthoringState, change: string): AuthoringState => ({ ...s, stateVersion: s.stateVersion + 1, lastChange: change });
const isDoc = (d: unknown): d is DocId => typeof d === "string" && (DOC_IDS as readonly string[]).includes(d);

/** A finished generation enters only if the records it was made from are still the current records. */
export function acceptDraft(state: AuthoringState, draft: GeneratedDraftV1, sourceSetAtStart: string): Result {
  if (sourceSetSha256(state.records) !== sourceSetAtStart || draft.request.sourceSetSha256 !== sourceSetAtStart) return { ok: false, code: "STALE_GENERATION" };
  if (DOC_IDS.some((d) => state.rights[d] === "REVOKED")) return { ok: false, code: "GENERATION_REFUSED_RIGHTS_REVOKED" };
  const s = bump(state, "GENERATED");
  return { ok: true, state: { ...s, draft: clone(draft), edited: clone(draft.questions), receipts: [], choices: [], reviewSeq: state.reviewSeq,
    baselineSnapshotSha256: snapshotSha(state.records), rightsSincePrep: { "doc-a": [state.rights["doc-a"]], "doc-b": [state.rights["doc-b"]] } } };
}

export function act(state: AuthoringState, req: Record<string, unknown>): Result {
  const a = req.action;
  switch (a) {
    case "SET_RECORDS": {
      const records = req.records as SourceRecord[];
      if (!Array.isArray(records) || records.length !== 2) return { ok: false, code: "RECORDS_INVALID" };
      const next = records.map((r, i) => ({ docId: DOC_IDS[i], label: String(r?.label ?? ""), title: String(r?.title ?? ""), text: String(r?.text ?? "") }));
      const p = recordProblems(next);
      if (p.length > 0) return { ok: false, code: `RECORDS_INVALID: ${p.join(", ")}` };
      const lang = req.language === "en" ? "en" : "ko";
      return { ok: true, state: { ...initialState(next, lang), stateVersion: state.stateVersion + 1, lastChange: "RECORDS" } };
    }
    case "EDIT_QUESTION": {
      if (state.edited === null || state.draft?.status !== "NEEDS_REVIEW") return { ok: false, code: "NO_DRAFT_TO_EDIT" };
      if (DOC_IDS.some((d) => state.rights[d] === "REVOKED")) return { ok: false, code: "EDIT_REFUSED_RIGHTS_REVOKED" };
      const edited = clone(state.edited);
      const q = edited.find((x) => x.questionId === req.questionId);
      if (q === undefined) return { ok: false, code: "UNKNOWN_QUESTION" };
      if (typeof req.text === "string") {
        const w = wordingProblem(req.text, LIMITS.questionMax);
        if (w !== null) return { ok: false, code: `EDIT_${w}` };
        q.text = req.text;
      }
      if (req.options !== undefined) {
        if (typeof req.options !== "object" || req.options === null) return { ok: false, code: "EDIT_OPTIONS_INVALID" };
        for (const [choiceId, text] of Object.entries(req.options as Record<string, unknown>)) {
          const o = q.options.find((x) => x.choiceId === choiceId);
          if (o === undefined) return { ok: false, code: "EDIT_UNKNOWN_OPTION" };
          const w = wordingProblem(text, LIMITS.optionMax);
          if (w !== null) return { ok: false, code: `EDIT_OPTION_${w}` };
          o.text = text as string;
        }
      }
      return { ok: true, state: { ...bump(state, "EDIT"), edited, choices: [] } };
    }
    case "DEMO_MARK_REVIEWED": {
      if (state.draft === null || state.edited === null) return { ok: false, code: "NO_DRAFT" };
      if (state.draft.status !== "NEEDS_REVIEW") return { ok: false, code: "REVIEW_REFUSED_DRAFT_ON_HOLD" };
      if (DOC_IDS.some((d) => state.rights[d] === "REVOKED")) return { ok: false, code: "REVIEW_REFUSED_RIGHTS_REVOKED" };
      if (req.draftSha256 !== canonicalSha256(state.edited)) return { ok: false, code: "REVIEW_REFUSED_STALE_VIEW" };
      for (const q of state.edited) {
        if (wordingProblem(q.text, LIMITS.questionMax) !== null || q.options.some((o) => wordingProblem(o.text, LIMITS.optionMax) !== null)) return { ok: false, code: "REVIEW_REFUSED_WORDING" };
      }
      // The review prepares the experience for the current source version and a fresh rights history (as D2-V1A).
      const prepared: AuthoringState = { ...state, baselineSnapshotSha256: snapshotSha(state.records),
        rightsSincePrep: { "doc-a": [state.rights["doc-a"]], "doc-b": [state.rights["doc-b"]] } };
      const ev = evaluate({ ...prepared, receipts: [] });
      if (ev.broken.length > 0) return { ok: false, code: "REVIEW_REFUSED_EVIDENCE_NOT_IN_SOURCE" };
      if (ev.quote === null || ev.quote.output.kind !== "DEMO_PREVIEW" || ev.quote.chainProblems.length > 0) return { ok: false, code: "REVIEW_REFUSED_B5_NOT_PREVIEW" };
      for (const q of state.edited) for (const e of q.evidence) {
        const s = keyOfSpan(ev.spans, q, e.evidenceId);
        if (s === undefined || !blockFor(ev.quote, s)) return { ok: false, code: "REVIEW_REFUSED_QUOTE_NOT_IN_B5" };
      }
      const reviewSeq = state.reviewSeq + 1;
      const reviewId = `demo-review-${reviewSeq}`;
      const receipts = state.edited.map((q) => {
        const body = expectedReceipt(prepared, q, ev.quote as ChainRun, reviewId);
        return { ...body, receiptDigest: canonicalSha256(body) } as Receipt;
      });
      return { ok: true, state: { ...bump(prepared, "REVIEW"), receipts, reviewSeq, choices: [] } };
    }
    case "VISITOR_SELECT": {
      const ev = evaluate(state);
      if (ev.status !== "CURRENT") return { ok: false, code: "VISITOR_NOT_CURRENT" };
      const q = state.edited?.find((x) => x.questionId === req.questionId);
      const r = state.receipts.find((x) => x.questionId === req.questionId);
      if (q === undefined || r === undefined || req.receiptDigest !== r.receiptDigest) return { ok: false, code: "VISITOR_STALE_RECEIPT" };
      if (!q.options.some((o) => o.choiceId === req.choiceId) || !q.evidence.some((e) => e.evidenceId === req.evidenceId)) return { ok: false, code: "VISITOR_CHOICE_INVALID" };
      const choices = [...state.choices.filter((c) => c.questionId !== q.questionId), { questionId: q.questionId, choiceId: req.choiceId as string, evidenceId: req.evidenceId as string, receiptDigest: r.receiptDigest }];
      return { ok: true, state: { ...bump(state, "CHOICE"), choices } };
    }
    case "MUTATE_SOURCE": {
      if (!isDoc(req.docId)) return { ok: false, code: "UNKNOWN_DOC" };
      const records = clone(state.records);
      const rec = records.find((r) => r.docId === req.docId) as SourceRecord;
      if (typeof req.title === "string") rec.title = req.title;
      if (typeof req.text === "string") rec.text = req.text;
      const p = recordProblems(records);
      if (p.length > 0) return { ok: false, code: `RECORDS_INVALID: ${p.join(", ")}` };
      if (JSON.stringify(records) === JSON.stringify(state.records)) return { ok: true, state: bump(state, "NO_OP") };
      return { ok: true, state: { ...bump(state, "SOURCE"), records, choices: [] } };
    }
    case "REVOKE_RIGHTS":
    case "RESTORE_RIGHTS": {
      if (!isDoc(req.docId)) return { ok: false, code: "UNKNOWN_DOC" };
      const target: RightsStatus = a === "REVOKE_RIGHTS" ? "REVOKED" : "DEMO_OWNED";
      if (state.rights[req.docId] === target) return { ok: true, state: bump(state, "NO_OP") };
      if (state.rightsSincePrep[req.docId].length >= LIMITS.historyMax) return { ok: false, code: "HISTORY_LIMIT" };
      const rights = { ...state.rights, [req.docId]: target };
      const rightsSincePrep = { ...state.rightsSincePrep, [req.docId]: [...state.rightsSincePrep[req.docId], target] };
      return { ok: true, state: { ...bump(state, "RIGHTS"), rights, rightsSincePrep, choices: [] } };
    }
    case "STATE":
      return { ok: true, state };
    default:
      return { ok: false, code: "UNKNOWN_ACTION" };
  }
}

function blockFor(quote: ChainRun, s: Span) {
  const sid = sourceIdOf(s.docId);
  return quote.output.blocks.find((b) => b.kind === "source-quote" && b.binding.sourceId === sid && b.binding.field === s.field && b.binding.start === s.start
    && b.binding.end === s.end && b.binding.quoteSha256 === sha256Hex(s.quote));
}

/** The JSON the authoring page draws. Text of a revoked record, draft wording and the visitor part are never included while held. */
export function view(state: AuthoringState) {
  const ev = evaluate(state);
  // Output boundary, checked on its own: while any record is withdrawn no draft wording or quote leaves the server.
  const held = ev.status === "BLOCKED" || DOC_IDS.some((d) => state.rights[d] === "REVOKED");
  const records = state.records.map((r) => {
    const revoked = state.rights[r.docId] === "REVOKED";
    return { docId: r.docId, label: r.label, rights: state.rights[r.docId], rightsLog: state.rightsSincePrep[r.docId],
      title: revoked ? null : r.title, text: revoked ? null : r.text,
      highlights: revoked || held ? [] : ev.spans.filter((s) => s.docId === r.docId).map((s) => ({ key: s.key, field: s.field, start: s.start, end: s.end })),
      warnings: revoked || held ? [] : (state.draft?.sourceWarnings ?? []).filter((w) => w.docId === r.docId).map((w) => ({ code: w.code, start: w.start, end: w.end })) };
  });
  const d = state.draft;
  const draft = d === null ? null : {
    provider: d.provider, usage: d.usage, request: d.request, rawResponseSha256: d.rawResponseSha256, status: d.status, holdReasons: d.holdReasons,
    rejected: d.rejected, draftSha256: state.edited === null ? null : canonicalSha256(state.edited),
    questions: held || state.edited === null ? [] : state.edited.map((q) => ({ questionId: q.questionId, text: q.text, textKind: q.textKind,
      options: q.options, evidence: q.evidence.map((e) => ({ ...e, currentlyFound: !ev.broken.some((b) => b.evidenceId === e.evidenceId),
        brokenCode: ev.broken.find((b) => b.evidenceId === e.evidenceId)?.code ?? null })) })),
    withheld: held,
  };
  let visitor: null | { questions: unknown[] } = null;
  if (ev.status === "CURRENT" && ev.quote !== null && state.edited !== null) {
    const quote = ev.quote;
    visitor = { questions: state.edited.map((q) => {
      const r = state.receipts.find((x) => x.questionId === q.questionId) as Receipt;
      const evidence = q.evidence.map((e) => {
        const s = keyOfSpan(ev.spans, q, e.evidenceId) as Span;
        const b = blockFor(quote, s);
        return b === undefined || b.kind !== "source-quote" ? null : { evidenceId: e.evidenceId, sourceLabel: b.display.sourceLabel, quote: b.display.quote, evidenceLabel: b.display.evidenceLabel };
      }).filter((x) => x !== null);
      return { questionId: q.questionId, text: q.text, receiptDigest: r.receiptDigest, evidence,
        options: q.options.map((o) => ({ choiceId: o.choiceId, stance: o.stance, text: o.text, evidenceId: o.evidenceId })),
        choice: state.choices.find((c) => c.questionId === q.questionId) ?? null };
    }) };
  }
  const summarize = (c: ChainRun | null) => c === null ? null : { kind: c.output.kind, codes: c.output.codes, blocks: c.output.blocks.length, pending: c.output.pending.length,
    b2Verdict: c.validation.verdict, specSha256: c.output.bindings.specSha256, snapshotSha256: c.output.bindings.snapshotSha256, outputDigest: c.output.outputDigest, chainProblems: c.chainProblems };
  return {
    viewVersion: VIEW_VERSION, authoringVersion: AUTHORING_VERSION, stateVersion: state.stateVersion, lastChange: state.lastChange, language: state.language,
    flags: { demoOnly: true, authenticatedReviewer: false, publishable: false, historicalTruthVerified: false, fictionalRecordsOnly: true },
    status: ev.status, reasons: ev.reasons, records, draft,
    review: { reviewId: state.receipts[0]?.reviewId ?? null, receiptChecks: ev.receiptChecks, receipts: state.receipts.map((r) => ({ questionId: r.questionId, receiptDigest: r.receiptDigest, generator: r.generator })) },
    b5: { quote: summarize(ev.quote), draft: summarize(ev.draftChain) },
    visitor, choices: state.choices.length,
  };
}
