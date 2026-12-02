// R2.2 authoring adapter (ADR-0015): versions, limits and shapes of the separately versioned authoring path.
// Nothing here changes B1-B5.2 or the D2-V1A/B demo-editorial contract. Model output enters only as GeneratedDraftV1,
// which is untrusted, held NEEDS_REVIEW until an explicit DEMO_ONLY review, and bound by its own receipt version.

export const AUTHORING_VERSION = "authoring-0.1";
export const DRAFT_VERSION = "generated-draft-1";
export const RECEIPT_VERSION = "authoring-receipt-0.1";
export const VIEW_VERSION = "authoring-view-0.1";

export const DOC_IDS = ["doc-a", "doc-b"] as const;
export type DocId = typeof DOC_IDS[number];
export const QUESTION_IDS = ["Q1", "Q2"] as const;
export const STANCES = ["RECORDED_VALUE", "INFERENCE", "WITHHOLD_JUDGEMENT"] as const;
export type Stance = typeof STANCES[number];

export const LIMITS = Object.freeze({
  labelMax: 40, titleMin: 2, titleMax: 120, textMin: 40, textMax: 1000,
  questions: 2, options: 3, evidenceMin: 1, evidenceMax: 3,
  questionMax: 160, optionMax: 160, quoteMinChars: 8, quoteMax: 400,
  rawResponseMax: 20000, historyMax: 15,
});

/** A user-supplied fictional record. `docId` is assigned by the system, never by the user or the model. */
export interface SourceRecord { docId: DocId; label: string; title: string; text: string }
/** Declared demo rights. Only DEMO_OWNED text may reach a visitor (B5.2). */
export type RightsStatus = "DEMO_OWNED" | "REVOKED";

/** Who produced a draft. The UI shows this verbatim; only LIVE_MODEL is presented as AI generation. */
export type ProviderKind = "LIVE_MODEL" | "RECORDED_LIVE_RESPONSE" | "TEST_SCRIPT";
export interface ProviderInfo { kind: ProviderKind; name: string; model: string; modelDigest: string | null }
export interface Usage { promptTokens: number | null; outputTokens: number | null; ms: number }

export interface VerifiedEvidence {
  evidenceId: string; docId: DocId; field: "title" | "text"; quote: string; start: number; end: number; quoteSha256: string;
  /** Exact, unique substring of the user's record: a direct quotation. It proves presence, never historical truth. */
  kind: "DIRECT_QUOTE";
}
export interface DraftOption { choiceId: string; stance: Stance; text: string; evidenceId: string | null }
export interface DraftQuestion {
  questionId: string; text: string; options: DraftOption[]; evidence: VerifiedEvidence[];
  /** Question and option wording are model-authored interpretation: never verified, always needs a human review. */
  textKind: "MODEL_INTERPRETIVE";
}
export interface Rejection { questionIndex: number | null; code: string; detail: string }
export interface GeneratedDraftV1 {
  draftVersion: typeof DRAFT_VERSION;
  provider: ProviderInfo;
  request: { promptVersion: string; promptSha256: string; sourceSetSha256: string; options: Record<string, string | number | boolean> };
  rawResponseSha256: string;
  usage: Usage;
  questions: DraftQuestion[];
  rejected: Rejection[];
  sourceWarnings: { docId: DocId; code: string; start: number; end: number }[];
  /** NEEDS_REVIEW: two grounded questions. HOLD: fewer than two, or the evidence does not cover both records. */
  status: "NEEDS_REVIEW" | "HOLD";
  holdReasons: string[];
}

/** JSON schema handed to the model as its structured-output format. The validator re-checks everything anyway. */
export const MODEL_OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["questions"],
  properties: {
    questions: {
      type: "array", minItems: 2, maxItems: 2,
      items: {
        type: "object", additionalProperties: false, required: ["text", "evidence", "options"],
        properties: {
          text: { type: "string" },
          evidence: { type: "array", minItems: 1, maxItems: 3, items: { type: "object", additionalProperties: false, required: ["docId", "quote"],
            properties: { docId: { type: "string", enum: ["doc-a", "doc-b"] }, quote: { type: "string" } } } },
          options: { type: "array", minItems: 3, maxItems: 3, items: { type: "object", additionalProperties: false, required: ["stance", "text", "evidenceIndex"],
            properties: { stance: { type: "string", enum: [...STANCES] }, text: { type: "string" }, evidenceIndex: { type: ["integer", "null"] } } } },
        },
      },
    },
  },
});
