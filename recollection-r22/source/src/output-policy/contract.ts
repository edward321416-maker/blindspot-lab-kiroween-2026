// VisitorOutputContract v0.1 (B5.2, ADR-0007): the typed, data-only visitor view built after B2 validate() and
// B3 run(). It never renders, publishes, authenticates or certifies truth. DEMO_SIMULATION is never an approval.
// No I/O, clock, randomness or dynamic code.

export const POLICY_VERSION = "visitor-output-0.1";
export const ADAPTER_VERSION = "b5.2-1";

export type OutputKind = "DEMO_PREVIEW" | "NEEDS_REVIEW" | "BLOCKED";
export type IssueSeverity = "BLOCKED" | "NEEDS_REVIEW";

/** Every issue code the adapter can emit, with its fixed severity. BLOCKED outranks NEEDS_REVIEW. */
export const ISSUE_SEVERITY: Readonly<Record<string, IssueSeverity>> = Object.freeze({
  // Input shape and binding to the genuine B2/B3 results.
  INPUT_NOT_CANONICAL: "BLOCKED",
  INPUT_BOUND_EXCEEDED: "BLOCKED",
  INPUT_INCOMPLETE: "BLOCKED",
  UNKNOWN_INPUT_FIELD: "BLOCKED",
  AUTHORITY_FIELD: "BLOCKED",
  CONTEXT_INVALID: "BLOCKED",
  MODE_NOT_PREVIEWABLE: "BLOCKED",
  VALIDATION_NOT_VALID: "BLOCKED",
  VALIDATION_REPORT_MISMATCH: "BLOCKED",
  RUNTIME_REFUSED: "BLOCKED",
  RUNTIME_RESULT_MISMATCH: "BLOCKED",
  UNKNOWN_OUTPUT_FIELD: "BLOCKED",
  UNKNOWN_OUTPUT_KIND: "BLOCKED",
  FORGED_AUTHORITY_FLAG: "BLOCKED",
  // Trusted register and per-field rights.
  REGISTER_INVALID: "BLOCKED",
  REGISTER_POLICY_MISMATCH: "BLOCKED",
  RIGHTS_ABSENT: "BLOCKED",
  RIGHTS_REVOKED: "BLOCKED",
  TEXT_RIGHTS_NOT_CLEARED: "BLOCKED",
  RIGHTS_TEXT_REUSE: "BLOCKED",
  RIGHTS_RESTORED_PENDING_REVIEW: "NEEDS_REVIEW",
  // Visible text and internal identifiers.
  UNSAFE_DISPLAY_TEXT: "BLOCKED",
  INTERNAL_ID_IN_DISPLAY: "BLOCKED",
  ANSWER_OR_FEEDBACK_TEXT: "BLOCKED",
  ENCODED_MARKUP: "BLOCKED",
  INVISIBLE_CHAR: "BLOCKED",
  URL_OR_MEDIA_REFERENCE: "BLOCKED",
  AUTHORITY_STATE_ID: "BLOCKED",
  OUTPUT_BOUND_EXCEEDED: "BLOCKED",
  UNREVIEWED_MODEL_TEXT: "NEEDS_REVIEW",
  FACT_TEXT_NOT_EXACT_QUOTE: "NEEDS_REVIEW",
  QUOTE_NOT_MEANINGFUL: "NEEDS_REVIEW",
  EDUCATIONAL_MODEL_UNREVIEWED: "NEEDS_REVIEW",
  INFERENCE_UNREVIEWED: "NEEDS_REVIEW",
  UNEXECUTED_NODE_UNRESOLVED: "NEEDS_REVIEW",
  DEPENDENCY_CLOSURE_UNPROVEN: "NEEDS_REVIEW",
  // Whole-experience holds.
  SOURCE_CHANGED_SINCE_BASELINE: "NEEDS_REVIEW",
  LANGUAGE_CONTEXT_MISMATCH: "NEEDS_REVIEW",
  AUDIENCE_CONTEXT_MISMATCH: "NEEDS_REVIEW",
});

/**
 * Every string the system itself may display (English, the only prepared language in v0.1).
 * A model-written heading or row label is shown only when it is byte-identical to one of the catalog entries below.
 */
export const SYSTEM_COPY: Readonly<Record<string, string>> = Object.freeze({
  BANNER: "FICTIONAL SYNTHETIC / NOT HISTORICAL FACT",
  DEMO_NOTICE: "Demo simulation preview. Nothing here has been reviewed or approved by a curator.",
  QUOTE_EVIDENCE: "Quoted from the record. A quote shows what the record says, not that it is true.",
  NO_CLAIM: "No quote from this record.",
  STEP_START: "The activity started.",
  STEP_READ: "Source quotes were shown.",
  STEP_COMPARE: "Two records were shown side by side.",
  STEP_NOT_ACCEPTED: "That action was not accepted.",
  HEADING_SOURCE_QUOTES: "Source quotes",
  HEADING_COMPARE: "Compare the records",
  LABEL_TITLE: "Title",
  LABEL_DATE: "Date",
  LABEL_STATUS: "Status",
  LABEL_SUMMARY: "Summary",
  LABEL_RECORD_TYPE: "Record type",
});

/** Neutral headings an info-panel may carry without review. */
export const HEADING_CATALOG: readonly string[] = Object.freeze([SYSTEM_COPY.HEADING_SOURCE_QUOTES, SYSTEM_COPY.HEADING_COMPARE]);
/** Neutral field names a compare row may carry without review. */
export const ROW_LABEL_CATALOG: readonly string[] = Object.freeze([
  SYSTEM_COPY.LABEL_TITLE, SYSTEM_COPY.LABEL_DATE, SYSTEM_COPY.LABEL_STATUS, SYSTEM_COPY.LABEL_SUMMARY, SYSTEM_COPY.LABEL_RECORD_TYPE,
]);

/** Machine label on every quote. Presence of the quoted bytes only: never entailment, never historical truth. */
export const SOURCE_QUOTE_PRESENT = "SOURCE_QUOTE_PRESENT";

export const LIMITS = Object.freeze({
  /** Canonical JSON bytes of the whole adapter input (spec 64 KiB, snapshot 256 KiB and steps 256 KiB fit). */
  inputCanonicalBytes: 1_048_576,
  maxBlocks: 256,
  displayBytes: 65_536,
  registerSources: 16,
  registerHistory: 16,
  registerLabel: 80,
});

/** Keys that claim authority. Rejected wherever a closed input object meets them (AUTHORITY_FIELD). */
export const AUTHORITY_NAMES: ReadonlySet<string> = new Set([
  "approval", "approved", "approve", "curatorApproval", "publication", "publish", "published", "publishable", "publishStatus",
  "verified", "verification", "historicallyVerified", "historicalTruthVerified", "review", "reviews", "reviewed", "reviewer",
  "receipt", "receipts", "signature", "renderOverride", "html", "trusted", "override",
]);

export type RightsStatus = "DEMO_OWNED" | "REVOKED" | "RESTRICTED";
export type TextRights = "DEMO_OWNED" | "RESTRICTED" | "UNKNOWN";

/** Trusted, system-owned DEMO_SIMULATION register: rights per source and text field, prepared context and baseline. */
export interface Register {
  registerVersion: string;
  registerId: string;
  reviewMode: "DEMO_SIMULATION";
  context: { language: string; ageBand: string };
  baseline: { snapshotSha256: string };
  sources: { sourceId: string; label: string; status: RightsStatus[]; textFields: Record<string, TextRights>; media: "NONE" | "PUBLIC_DOMAIN" }[];
}

export interface Binding { sourceId: string; field: string; start: number; end: number; quoteSha256: string; assetSha256: string; textRights: "DEMO_OWNED" }

export type Block =
  | { kind: "notice" | "step" | "heading"; display: { text: string }; digest: string }
  | { kind: "source-quote"; display: { sourceLabel: string; quote: string; evidenceLabel: string }; evidence: string; binding: Binding; digest: string }
  | {
    kind: "comparison-row";
    display: { label: string; leftSourceLabel: string; rightSourceLabel: string; left: string; right: string; evidenceLabel: string };
    evidence: string; binding: { left: Binding | null; right: Binding | null }; digest: string;
  };

export interface OutputIssue { code: string; path: string; severity: IssueSeverity; sourceId?: string; claimId?: string }

/** A visible sink that waits for a review the system cannot perform yet. Carries a text hash, never the text. */
export interface Pending { sink: string; reason: string; textSha256: string; reviewDigest: string }

export interface VisitorOutput {
  policyVersion: string;
  adapterVersion: string;
  kind: OutputKind;
  reviewMode: "DEMO_SIMULATION";
  demoSimulation: true;
  publishable: false;
  historicalTruthVerified: false;
  context: { language: string; ageBand: string } | null;
  /** Renderable only when kind is DEMO_PREVIEW; otherwise empty (fail closed for the whole preview). */
  blocks: Block[];
  pending: Pending[];
  issues: OutputIssue[];
  codes: string[];
  bindings: {
    specSha256: string | null; snapshotSha256: string | null; validationReportSha256: string | null;
    runtimeResultSha256: string | null; scriptSha256: string | null; registerSha256: string | null; contextSha256: string | null;
  };
  /** SHA-256 over policy version, snapshot hash and register hash: changes whenever source or rights change. */
  sourceDigest: string | null;
  /** SHA-256 of the canonical output without this field. Integrity of this record only. */
  outputDigest: string;
}
