// The four preregistered D1-BUILD primitives (design.md §4). Pure functions over an already validated spec:
// no I/O, no clock, no randomness, no dynamic code. Errors produce no output and therefore no event.

export const PRIMITIVE_EVENT: Readonly<Record<string, string>> = Object.freeze({
  "info-panel@1": "read",
  "compare-cards@1": "compared",
  "sequence-encoder@1": "encoded",
  "research-task@1": "completed",
});

/** Visible labels per claim kind (design.md §3). Labels describe evidence status, never historical truth. */
export const CLAIM_LABEL: Readonly<Record<string, string>> = Object.freeze({
  HISTORICAL_FACT: "Recorded fact",
  EDUCATIONAL_MODEL: "Educational model (not a historical reconstruction)",
  INFERENCE: "Inference",
  UNKNOWN: "Not established by the record",
});

/** syn-signal-1@1: an invented code table, not a historical telegraph code. Registry constant, never from a spec. */
export const SYN_SIGNAL_1: Readonly<Record<string, string>> = Object.freeze({
  A: "-*-", B: "*", C: "--", D: "*-*", E: "-", F: "**", G: "-**", H: "*--",
});
const TABLES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({ "syn-signal-1@1": SYN_SIGNAL_1 });
const ENCODABLE = /^[A-H]+( [A-H]+)*$/;

export interface Claim { id: string; statement: string; claimKind: string }
export interface GraphNode { id: string; type: string; params: Record<string, unknown> }
export type Outcome = { ok: true; output: Record<string, unknown> } | { ok: false; error: string };

const fail = (error: string): Outcome => ({ ok: false, error });

function claimOf(claims: ReadonlyMap<string, Claim>, id: string): Claim {
  const c = claims.get(id);
  if (c === undefined) throw new Error(`validated spec references missing claim ${id}`); // unreachable after B2
  return c;
}

function infoPanel(n: GraphNode, claims: ReadonlyMap<string, Claim>): Outcome {
  const items = (n.params.claimIds as string[]).map((id) => {
    const c = claimOf(claims, id);
    return { claimId: c.id, claimKind: c.claimKind, label: CLAIM_LABEL[c.claimKind], statement: c.statement };
  });
  return { ok: true, output: { type: "info-panel", nodeId: n.id, heading: n.params.heading, items } };
}

function compareCards(n: GraphNode, claims: ReadonlyMap<string, Claim>): Outcome {
  const cell = (id: string | null): { status: string; claimId: string | null; text: string | null } => {
    if (id === null) return { status: "NO_CLAIM", claimId: null, text: null };
    const c = claimOf(claims, id);
    return { status: c.claimKind === "UNKNOWN" ? "UNKNOWN" : "RECORDED", claimId: c.id, text: c.statement };
  };
  const rows = (n.params.rows as { label: string; leftClaimId: string | null; rightClaimId: string | null }[])
    .map((r) => ({ label: r.label, left: cell(r.leftClaimId), right: cell(r.rightClaimId) }));
  return {
    ok: true,
    output: { type: "compare-cards", nodeId: n.id, leftSourceId: n.params.leftSourceId, rightSourceId: n.params.rightSourceId, rows },
  };
}

function sequenceEncoder(n: GraphNode, claims: ReadonlyMap<string, Claim>, input: { text: string }): Outcome {
  const table = TABLES[n.params.tableId as string];
  if (table === undefined) return fail("UNSUPPORTED_TABLE"); // unreachable after B1
  const raw = input.text;
  if (raw.length === 0) return fail("EMPTY_INPUT");
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) > 127) return fail("UNSUPPORTED_SYMBOL");
  const text = raw.replace(/[a-z]/g, (c) => c.toUpperCase());
  if (text.length > (n.params.maxInputLen as number)) return fail("INPUT_TOO_LONG");
  if (!ENCODABLE.test(text)) return fail("UNSUPPORTED_SYMBOL");
  const code = text.split(" ").map((w) => [...w].map((ch) => table[ch]).join(" ")).join(" / ");
  const model = claimOf(claims, n.params.modelClaimId as string);
  return {
    ok: true,
    output: {
      type: "sequence-encoder", nodeId: n.id, tableId: n.params.tableId, input: text, code,
      modelClaimId: model.id, label: CLAIM_LABEL.EDUCATIONAL_MODEL,
    },
  };
}

function researchTask(n: GraphNode, claims: ReadonlyMap<string, Claim>): Outcome {
  const questions = (n.params.questions as { text: string; unknownClaimId: string }[]).map((q) => {
    const c = claimOf(claims, q.unknownClaimId);
    return { text: q.text, unknownClaimId: c.id, unknownStatement: c.statement };
  });
  // Never produces answers, correctness or feedback: the frozen contract has no choice or feedback primitive.
  return { ok: true, output: { type: "research-task", nodeId: n.id, questions, suggestedEvidence: [...(n.params.suggestedEvidence as string[])] } };
}

export function executePrimitive(n: GraphNode, claims: ReadonlyMap<string, Claim>, input: { text: string } | undefined): Outcome {
  switch (n.type) {
    case "info-panel@1":
      return infoPanel(n, claims);
    case "compare-cards@1":
      return compareCards(n, claims);
    case "sequence-encoder@1":
      return input === undefined ? fail("MISSING_INPUT") : sequenceEncoder(n, claims, input);
    case "research-task@1":
      return researchTask(n, claims);
    default:
      return fail("PRIMITIVE_NOT_ALLOWED"); // unreachable after B1/B2
  }
}
