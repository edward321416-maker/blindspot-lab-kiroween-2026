// DemoEditorialReceipt v0.1 and ReviewedDemoQuestionView v0.1 (D2-V1A, ADR-0009). A demo receipt is an integrity
// record of exactly what a self-asserted DEMO_EDITORIAL_REVIEW looked at; it is not a signature, an identity, a curator
// approval or a publication. D2-V1B (ADR-0012) adds the data-only demo case definition: the receipt keys are unchanged,
// and `createdForScenario` now carries the token declared by the case. No I/O, clock, randomness or dynamic code.

export const DEMO_API_VERSION = "d2-v1a-1";
export const EDITORIAL_POLICY_VERSION = "demo-editorial-0.1";
export const RECEIPT_VERSION = "demo-editorial-receipt-0.1";
export const VIEW_VERSION = "reviewed-demo-question-view-0.1";
export const CLOSURE = "WHOLE_EXPERIENCE_ON_ANY_SOURCE_OR_RIGHTS_CHANGE";

/**
 * The closed per-case action set (frozen in D2-V1A). D2-V1B (ADR-0012) keeps the two legacy change names as protocol
 * identifiers: SET_LEDGER_IN_SERVICE writes the case's declared `change.changed` value into its declared field, and
 * SET_LEDGER_NOT_RECORDED writes back `change.original`. Neither name implies a field or a value of any case.
 */
export const ACTIONS = ["STATE", "RESET", "DEMO_MARK_REVIEWED", "VISITOR_SELECT_EVIDENCE", "SET_LEDGER_IN_SERVICE", "SET_LEDGER_NOT_RECORDED",
  "NO_OP_REWRITE", "REVOKE_RIGHTS", "RESTORE_RIGHTS"] as const;
export type Action = typeof ACTIONS[number];
/** D2-V1B: the one session-level action. It switches the active case; every other action applies to the active case. */
export const SESSION_ACTIONS = [...ACTIONS, "SELECT_CASE"] as const;
export const QUESTION_IDS = ["Q1", "Q2"] as const;
export const CHOICE_IDS = ["Q1-A", "Q1-B", "Q1-C", "Q2-A", "Q2-B", "Q2-C"] as const;
/** Editorial source references are declared per case; this is only their shape. */
export const SOURCE_REF_ID = /^ref-[a-z0-9][a-z0-9-]{1,40}$/;
export const STANCES = ["RECORDED_VALUE", "INFERENCE", "WITHHOLD_JUDGEMENT"] as const;
/** Which state of the case's one declared change field a demo state holds. */
export const VARIANTS = ["ORIGINAL", "CHANGED"] as const;
export type Variant = typeof VARIANTS[number];

/** D2-V1B demo case catalog (viewer/demo-cases.json): data only, hash-locked, validated closed (ADR-0012). */
export const CASE_CATALOG_VERSION = "demo-cases-0.1";
export const CASE_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const SCENARIO_TOKEN = /^D2_[A-Z0-9_]{3,60}$/;
/** Who wrote a case's editorial template. None of these is a runtime model generation or a human review. */
export const AUTHORSHIP = ["SYSTEM_OWNER_EDITORIAL_FIXTURE", "DEVELOPER_SESSION_EDITORIAL_TEMPLATE"] as const;
export const TEXT_RIGHTS = ["DEMO_OWNED", "UNKNOWN", "RESTRICTED"] as const;
export const CASE_KEYS = ["caseId", "createdForScenario", "title", "intro", "authorship", "fixtures", "script", "intake", "change", "rightsSourceId"] as const;
export const CASE_FIXTURE_KEYS = ["snapshot", "register", "previewSpec", "draftSpec", "editorial"] as const;
export const INTAKE_KEYS = ["sourceId", "recordTypeField", "statusField"] as const;
export const CHANGE_KEYS = ["sourceId", "field", "claimId", "original", "changed"] as const;
export interface DemoCaseDef {
  caseId: string; createdForScenario: string; title: string; intro: string; authorship: string;
  fixtures: Record<typeof CASE_FIXTURE_KEYS[number], string>; script: string;
  intake: { sourceId: string; recordTypeField: string; statusField: string }[];
  change: { sourceId: string; field: string; claimId: string; original: string; changed: string };
  rightsSourceId: string;
}

/** System-owned Korean copy sent with responses. None of it judges an answer. */
export const DEMO_COPY = Object.freeze({
  ack: "선택한 근거를 기록했습니다",
  completion: "두 질문을 탐험했습니다",
  editorialBanner: "DEMO_EDITORIAL_REVIEW · 실제 큐레이터 승인 아님",
});

export const RECEIPT_KEYS = ["receiptVersion", "mode", "reviewAction", "reviewId", "questionId", "exactTextSha256", "choiceSetSha256", "sourceRefsSha256",
  "sourceSnapshotSha256", "rightsSnapshotSha256", "specSha256", "adapterOutputDigest", "outputPolicyVersion", "editorialPolicyVersion", "language",
  "learningGoalDigest", "dependencyDigest", "createdForScenario", "demoOnly", "humanReviewed", "publishable", "historicalTruthVerified", "receiptDigest"] as const;
export const VIEW_KEYS = ["kind", "viewVersion", "questionId", "trustedEditorialText", "language", "options", "sourceRefs", "receiptDigest", "demoOnly", "policyVersion"] as const;
export const EVENT_KEYS = ["eventId", "questionId", "choiceId", "sourceRefId", "fieldDigest", "receiptDigest"] as const;

/** The binding fields of a receipt and the reason code reported when the current value differs. */
export const BINDING_REASONS: Readonly<Record<string, string>> = Object.freeze({
  questionId: "QUESTION_MISMATCH",
  exactTextSha256: "TEXT_CHANGED",
  choiceSetSha256: "CHOICES_CHANGED",
  sourceRefsSha256: "SOURCE_REFS_CHANGED",
  sourceSnapshotSha256: "SOURCE_CHANGED",
  rightsSnapshotSha256: "RIGHTS_CHANGED",
  specSha256: "SPEC_CHANGED",
  adapterOutputDigest: "ADAPTER_CHANGED",
  outputPolicyVersion: "POLICY_CHANGED",
  editorialPolicyVersion: "POLICY_CHANGED",
  language: "LANGUAGE_MISMATCH",
  learningGoalDigest: "GOAL_CHANGED",
  dependencyDigest: "DEPENDENCY_CHANGED",
});

export interface EditorialOption { choiceId: string; stance: string; template: string }
export interface EditorialQuestion { questionId: string; text: string; sourceRefIds: string[]; dependsOn: string[]; options: EditorialOption[] }
export interface Editorial {
  editorialVersion: string; fixtureId: string; language: string; note: string; learningGoal: string;
  sourceRefs: { sourceRefId: string; sourceId: string; field: string; label: string }[];
  questions: EditorialQuestion[];
}

export interface DraftSourceRef { sourceRefId: string; label: string; field: string; quote: string; quoteSha256: string }
export interface Draft {
  questionId: string; language: string; text: string;
  options: { choiceId: string; stance: string; text: string }[];
  sourceRefs: DraftSourceRef[];
  textSha256: string; choiceSetSha256: string; sourceRefsSha256: string;
}
export type Binding = Record<keyof typeof BINDING_REASONS, string>;
export type Receipt = Binding & {
  receiptVersion: string; mode: "DEMO_SIMULATION"; reviewAction: "DEMO_MARK_REVIEWED"; reviewId: string; createdForScenario: string;
  demoOnly: true; humanReviewed: false; publishable: false; historicalTruthVerified: false; receiptDigest: string;
};
export interface QuestionView {
  kind: "DEMO_REVIEWED_QUESTION"; viewVersion: string; questionId: string; trustedEditorialText: string; language: string;
  options: { choiceId: string; stance: string; text: string }[];
  sourceRefs: DraftSourceRef[]; receiptDigest: string; demoOnly: true; policyVersion: string;
}
export interface ChoiceEvent { eventId: string; questionId: string; choiceId: string; sourceRefId: string; fieldDigest: string; receiptDigest: string }
