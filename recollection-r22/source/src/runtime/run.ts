// B3 restricted runtime (design.md §6, ADR-0004). Executes a declarative visitor script against an ExperienceSpec
// only after re-validating it with the B1/B2 validator on a private canonical copy, and only if the caller's
// validation report is byte-identical to the fresh one. Output is structured data only: no HTML, no network,
// no filesystem, no clock, no randomness, no dynamic code, no approval or publication.
import { canonicalize, isPlainObject, sha256Hex } from "../contract/jcs.ts";
import type { Mode } from "../contract/spec.ts";
import { stableCanonicalCopy } from "../validator/detach.ts";
import { validate } from "../validator/validate.ts";
import type { ValidationResult } from "../validator/validate.ts";
import { executePrimitive, PRIMITIVE_EVENT } from "./primitives.ts";
import type { Claim, GraphNode } from "./primitives.ts";

export const RUNTIME_VERSION = "b3-1";
export const MAX_STEPS = 50;
export const MAX_STEPS_BYTES = 262_144;
export const MAX_SCRIPT_TEXT = 1_000;

export type RefusalCode = "SCRIPT_INVALID" | "STEP_LIMIT" | "RUNTIME_REFUSED_UNVALIDATED" | "SCRIPT_UNAUTHORIZED_EVENT" | "OUTPUT_LIMIT";

export interface Step {
  index: number;
  node: string | null;
  primitive: string | null;
  event: string | null;
  output: Record<string, unknown> | null;
  error: string | null;
  fromState: string;
  toState: string;
}

export interface RuntimeResult {
  runtimeVersion: string;
  mode: Mode;
  error: RefusalCode | null;
  errorDetail: Record<string, unknown> | null;
  specSha256: string | null;
  snapshotSha256: string | null;
  validationReportSha256: string | null;
  steps: Step[];
  stateTrace: string[];
  finalState: string | null;
  terminalReached: boolean;
  firstErrorStep: number | null;
  historicallyVerified: false;
  publishable: false;
  /** SHA-256 of JCS(steps) (design.md §6). Proves trace identity, never real-world truth. */
  resultSha256: string;
}

export interface RunOptions {
  mode: Mode;
  /** Report from validate() on the same spec, snapshot and mode. Re-derived and compared byte-for-byte. */
  validation?: unknown;
}

interface Action { event?: string; node?: string; input?: { text: string } }
interface ValidSpec {
  claims: Claim[];
  graph: { nodes: GraphNode[]; stateMachine: { initial: string; terminal: string[]; transitions: { from: string; event: string; to: string }[] } };
}

const EMPTY_SHA = sha256Hex(canonicalize([]));

/**
 * Private immutable-by-construction copy: one bounded single-read pass, then plain JSON data only (B5.1, ADR-0006).
 * Non-canonical input, throwing getters or traps, and inputs over the copy bound fail closed (undefined).
 */
function canonicalCopy(v: unknown): unknown {
  return stableCanonicalCopy(v);
}

function refuse(mode: Mode, error: RefusalCode, errorDetail: Record<string, unknown>,
  hashes: { specSha256?: string | null; snapshotSha256?: string | null; validationReportSha256?: string | null } = {}): RuntimeResult {
  return {
    runtimeVersion: RUNTIME_VERSION, mode, error, errorDetail,
    specSha256: hashes.specSha256 ?? null, snapshotSha256: hashes.snapshotSha256 ?? null,
    validationReportSha256: hashes.validationReportSha256 ?? null,
    steps: [], stateTrace: [], finalState: null, terminalReached: false, firstErrorStep: null,
    historicallyVerified: false, publishable: false, resultSha256: EMPTY_SHA,
  };
}

/** Script grammar: [{ event: "user:start" }] or [{ node, input? }]; only sequence-encoder takes { text }. */
function checkActions(actions: unknown[], nodes: ReadonlyMap<string, GraphNode>): { error: RefusalCode; detail: Record<string, unknown> } | null {
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    const bad = (reason: string, error: RefusalCode = "SCRIPT_INVALID") => ({ error, detail: { index: i, reason } });
    if (!isPlainObject(a)) return bad("NOT_OBJECT");
    const keys = Object.keys(a);
    if (Object.hasOwn(a, "event")) {
      if (keys.length !== 1) return bad("UNEXPECTED_FIELD");
      if (a.event !== "user:start") return bad("ONLY_USER_START_EVENT", "SCRIPT_UNAUTHORIZED_EVENT");
      continue;
    }
    if (!Object.hasOwn(a, "node")) return bad("MISSING_EVENT_OR_NODE");
    if (keys.some((k) => k !== "node" && k !== "input")) return bad("UNEXPECTED_FIELD");
    const node = typeof a.node === "string" ? nodes.get(a.node) : undefined;
    if (node === undefined) return bad("UNKNOWN_NODE");
    if (node.type === "sequence-encoder@1") {
      const input = a.input;
      if (!isPlainObject(input) || Object.keys(input).length !== 1 || typeof input.text !== "string") return bad("INVALID_INPUT");
      if (input.text.length > MAX_SCRIPT_TEXT || !input.text.isWellFormed()) return bad("INVALID_INPUT");
    } else if (Object.hasOwn(a, "input")) {
      return bad("INPUT_NOT_ACCEPTED");
    }
  }
  return null;
}

/**
 * Run a visitor script. Pre-execution checks, in order: script is an array; at most MAX_STEPS actions (STEP_LIMIT),
 * checked on the caller's array and again on the single canonical copy that is executed (B5.1, ADR-0006); fresh
 * validation is VALID and equals the supplied report (RUNTIME_REFUSED_UNVALIDATED); every action is well formed.
 * `options.mode` and `options.validation` are each read once.
 */
export function run(spec: unknown, snapshot: unknown, script: unknown, options: RunOptions): RuntimeResult {
  const mode = options.mode;
  if (mode !== "STANDARD" && mode !== "UNIT_SMOKE") throw new TypeError("mode must be STANDARD or UNIT_SMOKE");
  const suppliedValidation = options.validation;
  if (!Array.isArray(script)) return refuse(mode, "SCRIPT_INVALID", { index: null, reason: "NOT_ARRAY" });
  if (script.length > MAX_STEPS) return refuse(mode, "STEP_LIMIT", { length: script.length, max: MAX_STEPS });

  // The script is copied before the spec and the snapshot are read, and the bound is checked on the copy that runs.
  const actions = canonicalCopy(script);
  if (Array.isArray(actions) && actions.length > MAX_STEPS) return refuse(mode, "STEP_LIMIT", { length: actions.length, max: MAX_STEPS });
  const specCopy = canonicalCopy(spec);
  const snapshotCopy = canonicalCopy(snapshot);
  if (specCopy === undefined || snapshotCopy === undefined) {
    return refuse(mode, "RUNTIME_REFUSED_UNVALIDATED", { reason: "INPUT_NOT_CANONICAL" });
  }
  const fresh: ValidationResult = validate(specCopy, snapshotCopy, { mode });
  const hashes = { specSha256: fresh.specSha256, snapshotSha256: fresh.snapshotSha256, validationReportSha256: fresh.reportSha256 };
  if (fresh.verdict !== "VALID") {
    return refuse(mode, "RUNTIME_REFUSED_UNVALIDATED", { reason: "VALIDATION_NOT_VALID", verdict: fresh.verdict, codes: fresh.codes }, hashes);
  }
  if (suppliedValidation === undefined) return refuse(mode, "RUNTIME_REFUSED_UNVALIDATED", { reason: "VALIDATION_MISSING" }, hashes);
  const supplied = canonicalCopy(suppliedValidation);
  if (supplied === undefined || canonicalize(supplied) !== canonicalize(fresh)) {
    return refuse(mode, "RUNTIME_REFUSED_UNVALIDATED", { reason: "VALIDATION_MISMATCH" }, hashes);
  }
  if (!Array.isArray(actions)) return refuse(mode, "SCRIPT_INVALID", { index: null, reason: "NOT_CANONICAL" }, hashes);

  const s = specCopy as ValidSpec;
  const nodes = new Map<string, GraphNode>(s.graph.nodes.map((n) => [n.id, n]));
  const claims = new Map<string, Claim>(s.claims.map((c) => [c.id, c]));
  const bad = checkActions(actions, nodes);
  if (bad !== null) return refuse(mode, bad.error, bad.detail, hashes);

  // B2 guarantees unique (from, event) pairs, so a map lookup is the "first matching transition".
  const sm = s.graph.stateMachine;
  const transitions = new Map<string, string>(sm.transitions.map((t) => [`${t.from}\u0000${t.event}`, t.to]));
  let state = sm.initial;
  const stateTrace = [state];
  const steps: Step[] = [];
  let bytes = 2; // "[]"
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i] as Action;
    let node: string | null = null;
    let primitive: string | null = null;
    let event: string | null = null;
    let output: Record<string, unknown> | null = null;
    let error: string | null = null;
    if (a.event !== undefined) {
      event = "user:start";
    } else {
      const n = nodes.get(a.node as string) as GraphNode;
      node = n.id;
      primitive = n.type;
      const outcome = executePrimitive(n, claims, a.input);
      if (outcome.ok) {
        output = outcome.output;
        event = `${n.id}.${PRIMITIVE_EVENT[n.type]}`;
      } else {
        error = outcome.error;
      }
    }
    const next = event === null ? state : (transitions.get(`${state}\u0000${event}`) ?? state);
    const step: Step = { index: i, node, primitive, event, output, error, fromState: state, toState: next };
    bytes += Buffer.byteLength(canonicalize(step), "utf8") + (i > 0 ? 1 : 0);
    if (bytes > MAX_STEPS_BYTES) {
      return { ...refuse(mode, "OUTPUT_LIMIT", { index: i, maxBytes: MAX_STEPS_BYTES }, hashes), steps, stateTrace, finalState: state,
        terminalReached: sm.terminal.includes(state), firstErrorStep: steps.find((x) => x.error !== null)?.index ?? null,
        resultSha256: sha256Hex(canonicalize(steps)) };
    }
    state = next;
    steps.push(step);
    stateTrace.push(state);
  }
  return {
    runtimeVersion: RUNTIME_VERSION, mode, error: null, errorDetail: null, ...hashes,
    steps, stateTrace, finalState: state, terminalReached: sm.terminal.includes(state),
    firstErrorStep: steps.find((x) => x.error !== null)?.index ?? null,
    historicallyVerified: false, publishable: false, resultSha256: sha256Hex(canonicalize(steps)),
  };
}
