// B5.2 VisitorOutputContract v0.1 adapter (ADR-0007). Runs after the genuine B2 validate() and B3 run():
// the caller's input is copied once, B2 and B3 are re-derived on that copy and must equal the supplied results,
// then every potentially visible sink of the whole spec is checked against a closed policy. Only system-owned copy
// and exact rights-cleared quotes from the trusted snapshot (SOURCE_QUOTE_PRESENT) can appear, and only when nothing
// in the experience needs review. Data only: no rendering, I/O, clock, randomness, dynamic code, approval or publication.
import { canonicalize, canonicalSha256, isPlainObject, pointer, sha256Hex } from "../contract/jcs.ts";
import { run } from "../runtime/run.ts";
import type { RuntimeResult } from "../runtime/run.ts";
import { stableCanonicalCopy } from "../validator/detach.ts";
import { unsafeTextReason } from "../validator/unsafe-text.ts";
import { validate } from "../validator/validate.ts";
import { ADAPTER_VERSION, AUTHORITY_NAMES, HEADING_CATALOG, ISSUE_SEVERITY, LIMITS, POLICY_VERSION, ROW_LABEL_CATALOG,
  SOURCE_QUOTE_PRESENT, SYSTEM_COPY } from "./contract.ts";
import type { Binding, Block, OutputIssue, OutputKind, Pending, Register, VisitorOutput } from "./contract.ts";
import { buildReuseIndex, escalationCodes, hasAuthorityToken, hasInternalId, hasInvisibleChar, quoteIsMeaningful,
  reusesProtectedText } from "./text-policy.ts";
import type { ReuseIndex } from "./text-policy.ts";

export { ADAPTER_VERSION, HEADING_CATALOG, ISSUE_SEVERITY, LIMITS, POLICY_VERSION, ROW_LABEL_CATALOG, SOURCE_QUOTE_PRESENT,
  SYSTEM_COPY } from "./contract.ts";
export type { Block, OutputIssue, OutputKind, Pending, Register, VisitorOutput } from "./contract.ts";

const INPUT_KEYS: readonly string[] = ["spec", "snapshot", "script", "validation", "runtime", "register", "context"];
const LANGUAGES: readonly string[] = ["en", "ko"];
const AGE_BANDS: readonly string[] = ["AGES_8_11", "AGES_12_15", "AGES_16_18", "ADULT_GENERAL"];
/** Same allowlist as B2: only these item-level licenses can carry owned demo text. */
const OPEN_LICENSES: ReadonlySet<string> = new Set(["CC0-1.0", "PDM-1.0"]);
const HEX64 = /^[0-9a-f]{64}$/;
const SOURCE_ID = /^src:[a-z0-9][a-z0-9._-]{2,63}$/;
const REGISTER_ID = /^reg:[a-z0-9][a-z0-9._-]{2,63}$/;
const FIELD_NAME = /^[a-z][a-zA-Z0-9]{0,31}$/;

interface Locator { field: string; start: number; end: number; quoteSha256: string }
interface Claim { id: string; statement: string; claimKind: string; sourceId?: string; locator?: Locator }
interface Node { id: string; type: string; params: Record<string, unknown> }
interface Spec {
  claims: Claim[];
  plan: { audience: { ageBand: string; language: string }; objects: string[] };
  graph: { nodes: Node[]; stateMachine: { states: string[] } };
}
interface Asset { id: string; license: string; content: Record<string, string>; sha256: string }
type SourceEntry = Register["sources"][number];
type Ids = { sourceId?: string; claimId?: string };

class Issues {
  readonly list: OutputIssue[] = [];
  add(code: string, path: string, ids: Ids = {}): void {
    const severity = ISSUE_SEVERITY[code];
    if (severity === undefined) throw new Error(`unregistered issue code ${code}`);
    const issue: OutputIssue = { code, path, severity };
    if (ids.sourceId !== undefined) issue.sourceId = ids.sourceId;
    if (ids.claimId !== undefined) issue.claimId = ids.claimId;
    this.list.push(issue);
  }
  blocked(): boolean {
    return this.list.some((i) => i.severity === "BLOCKED");
  }
}

/** Unknown keys of a closed object: AUTHORITY_FIELD for names that claim authority, `code` for the rest. */
function closed(v: Record<string, unknown>, allowed: readonly string[], path: string, code: string, out: Issues): void {
  for (const k of Object.keys(v)) {
    if (!allowed.includes(k)) out.add(AUTHORITY_NAMES.has(k) ? "AUTHORITY_FIELD" : code, pointer(path, k));
  }
}

const str = (v: unknown, min: number, max: number): v is string => typeof v === "string" && v.length >= min && v.length <= max;

function checkContext(v: unknown, out: Issues): { mode: "STANDARD" | "UNIT_SMOKE"; language: string; ageBand: string } | null {
  if (!isPlainObject(v)) {
    out.add("CONTEXT_INVALID", "/context");
    return null;
  }
  closed(v, ["mode", "language", "ageBand"], "/context", "CONTEXT_INVALID", out);
  const { mode, language, ageBand } = v;
  if ((mode !== "STANDARD" && mode !== "UNIT_SMOKE") || typeof language !== "string" || !LANGUAGES.includes(language)
    || typeof ageBand !== "string" || !AGE_BANDS.includes(ageBand)) {
    out.add("CONTEXT_INVALID", "/context");
    return null;
  }
  return { mode, language, ageBand };
}

/** The trusted register is still checked against a closed schema: system data can be wrong too. */
function checkRegister(v: unknown, out: Issues): Register | null {
  const before = out.list.length;
  const bad = (path: string): void => out.add("REGISTER_INVALID", path);
  if (!isPlainObject(v)) {
    bad("/register");
    return null;
  }
  closed(v, ["registerVersion", "registerId", "reviewMode", "context", "baseline", "sources"], "/register", "REGISTER_INVALID", out);
  if (typeof v.registerVersion !== "string") bad("/register/registerVersion");
  else if (v.registerVersion !== POLICY_VERSION) out.add("REGISTER_POLICY_MISMATCH", "/register/registerVersion");
  if (typeof v.registerId !== "string" || !REGISTER_ID.test(v.registerId)) bad("/register/registerId");
  if (v.reviewMode !== "DEMO_SIMULATION") bad("/register/reviewMode");
  const ctx = v.context;
  if (!isPlainObject(ctx)) bad("/register/context");
  else {
    closed(ctx, ["language", "ageBand"], "/register/context", "REGISTER_INVALID", out);
    if (typeof ctx.language !== "string" || !LANGUAGES.includes(ctx.language)) bad("/register/context/language");
    if (typeof ctx.ageBand !== "string" || !AGE_BANDS.includes(ctx.ageBand)) bad("/register/context/ageBand");
  }
  const base = v.baseline;
  if (!isPlainObject(base)) bad("/register/baseline");
  else {
    closed(base, ["snapshotSha256"], "/register/baseline", "REGISTER_INVALID", out);
    if (typeof base.snapshotSha256 !== "string" || !HEX64.test(base.snapshotSha256)) bad("/register/baseline/snapshotSha256");
  }
  const sources = v.sources;
  if (!Array.isArray(sources) || sources.length < 1 || sources.length > LIMITS.registerSources) bad("/register/sources");
  else {
    const seen = new Set<string>();
    sources.forEach((s, i) => {
      const p = pointer("/register/sources", i);
      if (!isPlainObject(s)) {
        bad(p);
        return;
      }
      closed(s, ["sourceId", "label", "status", "textFields", "media"], p, "REGISTER_INVALID", out);
      if (typeof s.sourceId !== "string" || !SOURCE_ID.test(s.sourceId) || seen.has(s.sourceId)) bad(pointer(p, "sourceId"));
      else seen.add(s.sourceId);
      const label = s.label;
      if (!str(label, 1, LIMITS.registerLabel) || unsafeTextReason(label) !== null || hasInvisibleChar(label) || hasInternalId(label)) {
        bad(pointer(p, "label"));
      }
      const status = s.status;
      if (!Array.isArray(status) || status.length < 1 || status.length > LIMITS.registerHistory
        || !status.every((x) => x === "DEMO_OWNED" || x === "REVOKED" || x === "RESTRICTED")) bad(pointer(p, "status"));
      const tf = s.textFields;
      if (!isPlainObject(tf) || Object.keys(tf).length < 1 || Object.keys(tf).length > 8
        || !Object.entries(tf).every(([k, x]) => FIELD_NAME.test(k) && (x === "DEMO_OWNED" || x === "RESTRICTED" || x === "UNKNOWN"))) {
        bad(pointer(p, "textFields"));
      }
      if (s.media !== "NONE" && s.media !== "PUBLIC_DOMAIN") bad(pointer(p, "media"));
    });
  }
  return out.list.length === before ? (v as unknown as Register) : null;
}

const RUNTIME_KEYS: readonly string[] = ["runtimeVersion", "mode", "error", "errorDetail", "specSha256", "snapshotSha256",
  "validationReportSha256", "steps", "stateTrace", "finalState", "terminalReached", "firstErrorStep", "historicallyVerified",
  "publishable", "resultSha256"];
const ERROR_DETAIL_KEYS: readonly string[] = ["index", "reason", "length", "max", "verdict", "codes", "maxBytes"];
const STEP_KEYS: readonly string[] = ["index", "node", "primitive", "event", "output", "error", "fromState", "toState"];
const OUTPUT_KEYS: Readonly<Record<string, readonly string[]>> = {
  "info-panel": ["type", "nodeId", "heading", "items"],
  "compare-cards": ["type", "nodeId", "leftSourceId", "rightSourceId", "rows"],
  "sequence-encoder": ["type", "nodeId", "tableId", "input", "code", "modelClaimId", "label"],
  "research-task": ["type", "nodeId", "questions", "suggestedEvidence"],
};
const NESTED_KEYS: Readonly<Record<string, readonly string[]>> = {
  items: ["claimId", "claimKind", "label", "statement"],
  rows: ["label", "left", "right"],
  questions: ["text", "unknownClaimId", "unknownStatement"],
};
const CELL_KEYS: readonly string[] = ["status", "claimId", "text"];

/** Recursive allowlist of everything a B3 RuntimeResult may contain. Unknown fields and kinds are never dropped. */
function checkRuntimeShape(v: unknown, base: string, out: Issues): void {
  const field = (path: string): void => out.add("UNKNOWN_OUTPUT_FIELD", path);
  if (!isPlainObject(v)) {
    field(base);
    return;
  }
  closed(v, RUNTIME_KEYS, base, "UNKNOWN_OUTPUT_FIELD", out);
  if (isPlainObject(v.errorDetail)) closed(v.errorDetail, ERROR_DETAIL_KEYS, pointer(base, "errorDetail"), "UNKNOWN_OUTPUT_FIELD", out);
  if (!Array.isArray(v.steps)) {
    field(pointer(base, "steps"));
    return;
  }
  v.steps.forEach((step, i) => {
    const sp = pointer(pointer(base, "steps"), i);
    if (!isPlainObject(step)) {
      field(sp);
      return;
    }
    closed(step, STEP_KEYS, sp, "UNKNOWN_OUTPUT_FIELD", out);
    const o = step.output;
    if (o === null || o === undefined) return;
    const op = pointer(sp, "output");
    if (!isPlainObject(o)) {
      field(op);
      return;
    }
    const keys = typeof o.type === "string" && Object.hasOwn(OUTPUT_KEYS, o.type) ? OUTPUT_KEYS[o.type] : undefined;
    if (keys === undefined) {
      out.add("UNKNOWN_OUTPUT_KIND", pointer(op, "type"));
      return;
    }
    closed(o, keys, op, "UNKNOWN_OUTPUT_FIELD", out);
    for (const [name, nested] of Object.entries(NESTED_KEYS)) {
      const list = o[name];
      if (!Object.hasOwn(o, name)) continue;
      if (!Array.isArray(list)) {
        field(pointer(op, name));
        continue;
      }
      list.forEach((item, j) => {
        const ip = pointer(pointer(op, name), j);
        if (!isPlainObject(item)) {
          field(ip);
          return;
        }
        closed(item, nested, ip, "UNKNOWN_OUTPUT_FIELD", out);
        if (name !== "rows") return;
        for (const side of ["left", "right"]) {
          const cell = item[side];
          if (isPlainObject(cell)) closed(cell, CELL_KEYS, pointer(ip, side), "UNKNOWN_OUTPUT_FIELD", out);
          else field(pointer(ip, side));
        }
      });
    }
    if (Object.hasOwn(o, "suggestedEvidence") && (!Array.isArray(o.suggestedEvidence) || !o.suggestedEvidence.every((x) => typeof x === "string"))) {
      field(pointer(op, "suggestedEvidence"));
    }
  });
}

/** Caller-supplied flags that try to claim truth or publication. The genuine values are always false. */
function checkForgedFlags(v: unknown, base: string, out: Issues): void {
  if (!isPlainObject(v)) return;
  for (const k of ["publishable", "historicallyVerified", "historicalTruthVerified"]) {
    if (Object.hasOwn(v, k) && v[k] !== false) out.add("FORGED_AUTHORITY_FLAG", pointer(base, k));
  }
  const status = v.status;
  if (isPlainObject(status) && Object.hasOwn(status, "historicallyVerified") && status.historicallyVerified !== false) {
    out.add("FORGED_AUTHORITY_FLAG", pointer(pointer(base, "status"), "historicallyVerified"));
  }
}

const hashOrNull = (v: unknown): string | null => {
  try {
    return canonicalSha256(v);
  } catch {
    return null;
  }
};

/** Policy over every potentially visible sink of a B2-valid spec, plus the blocks for the executed steps. */
function evaluate(spec: Spec, assets: ReadonlyMap<string, Asset>, register: Register, runtime: RuntimeResult, out: Issues,
  addPending: (sink: string, reason: string, text: string) => void, digestBase: Record<string, unknown>): Block[] {
  const entries = new Map<string, SourceEntry>(register.sources.map((e) => [e.sourceId, e]));
  const current = (e: SourceEntry): string => e.status[e.status.length - 1];
  const fieldRights = (e: SourceEntry | undefined, field: string): string | undefined =>
    e !== undefined && Object.hasOwn(e.textFields, field) ? e.textFields[field] : undefined;

  // Text that may not be copied into model-written strings: every field without explicit owned demo rights.
  const protectedTexts: string[] = [];
  for (const a of assets.values()) {
    const e = entries.get(a.id);
    for (const [field, text] of Object.entries(a.content)) {
      if (!OPEN_LICENSES.has(a.license) || e === undefined || current(e) !== "DEMO_OWNED" || fieldRights(e, field) !== "DEMO_OWNED") protectedTexts.push(text);
    }
  }
  const reuse: ReuseIndex = buildReuseIndex(protectedTexts);

  const hold = (code: string, sink: string, text: string, ids: Ids = {}): void => {
    out.add(code, sink, ids);
    addPending(sink, code, text);
  };
  /** A model-written string in a visible sink: held for review, and escalated when it is hostile or copies protected text. */
  const modelText = (text: string, sink: string, code: string, ids: Ids = {}): void => {
    hold(code, sink, text, ids);
    for (const c of escalationCodes(text)) out.add(c, sink, ids);
    if (reusesProtectedText(text, reuse)) out.add("RIGHTS_TEXT_REUSE", sink, ids);
  };

  // Identifiers that read as approval or publication (B5-10); they never reach a display string either way.
  spec.graph.stateMachine.states.forEach((s, i) => {
    if (hasAuthorityToken(s)) out.add("AUTHORITY_STATE_ID", pointer("/graph/stateMachine/states", i));
  });
  spec.graph.nodes.forEach((n, i) => {
    if (hasAuthorityToken(n.id)) out.add("AUTHORITY_STATE_ID", pointer(pointer("/graph/nodes", i), "id"));
  });

  // Rights of every referenced source; revocation blocks, restoration only returns to review.
  const referenced = new Set<string>(spec.plan.objects);
  for (const c of spec.claims) if (c.sourceId !== undefined) referenced.add(c.sourceId);
  for (const n of spec.graph.nodes) {
    for (const k of ["leftSourceId", "rightSourceId", "tableSourceId"]) if (typeof n.params[k] === "string") referenced.add(n.params[k] as string);
  }
  for (const id of [...referenced].sort()) {
    const e = entries.get(id);
    if (e === undefined) out.add("RIGHTS_ABSENT", "/register/sources", { sourceId: id });
    else if (current(e) === "REVOKED") out.add("RIGHTS_REVOKED", "/register/sources", { sourceId: id });
    else if (current(e) === "RESTRICTED") out.add("TEXT_RIGHTS_NOT_CLEARED", "/register/sources", { sourceId: id });
    else if (e.status.slice(0, -1).includes("REVOKED")) out.add("RIGHTS_RESTORED_PENDING_REVIEW", "/register/sources", { sourceId: id });
  }

  // Claims: only a HISTORICAL_FACT whose statement is exactly its own rights-cleared quote can be shown, as a quote.
  const claimIndex = new Map<string, number>(spec.claims.map((c, i) => [c.id, i]));
  const quotes = new Map<string, { quote: string; binding: Binding } | null>();
  const claimIssues = new Map<string, OutputIssue[]>();
  const claimSink = (id: string): { quote: string; binding: Binding } | null => {
    if (quotes.has(id)) {
      // A claim shared by several nodes: replay its issues so each node that shows it is held too (deduplicated later).
      out.list.push(...(claimIssues.get(id) ?? []));
      return quotes.get(id) ?? null;
    }
    const first = out.list.length;
    const i = claimIndex.get(id) as number;
    const c = spec.claims[i];
    const p = pointer("/claims", i);
    const ids = { claimId: c.id };
    let result: { quote: string; binding: Binding } | null = null;
    if (c.claimKind === "HISTORICAL_FACT" && c.sourceId !== undefined && c.locator !== undefined && assets.has(c.sourceId)) {
      const a = assets.get(c.sourceId) as Asset;
      const loc = c.locator;
      const quote = a.content[loc.field].slice(loc.start, loc.end);
      let ok = true;
      if (c.statement !== quote) {
        modelText(c.statement, pointer(p, "statement"), "FACT_TEXT_NOT_EXACT_QUOTE", ids);
        ok = false;
      }
      if (!quoteIsMeaningful(quote)) {
        hold("QUOTE_NOT_MEANINGFUL", pointer(p, "locator"), quote, ids);
        ok = false;
      }
      if (fieldRights(entries.get(a.id), loc.field) !== "DEMO_OWNED") {
        out.add("TEXT_RIGHTS_NOT_CLEARED", pointer(p, "locator"), { claimId: c.id, sourceId: a.id });
        ok = false;
      }
      if (unsafeTextReason(quote) !== null || hasInvisibleChar(quote)) {
        out.add("UNSAFE_DISPLAY_TEXT", pointer(p, "locator"), { claimId: c.id, sourceId: a.id });
        ok = false;
      }
      if (ok) {
        result = {
          quote,
          binding: { sourceId: a.id, field: loc.field, start: loc.start, end: loc.end, quoteSha256: sha256Hex(quote), assetSha256: a.sha256, textRights: "DEMO_OWNED" },
        };
      }
    } else if (c.claimKind === "EDUCATIONAL_MODEL") {
      modelText(c.statement, pointer(p, "statement"), "EDUCATIONAL_MODEL_UNREVIEWED", ids);
    } else if (c.claimKind === "INFERENCE") {
      modelText(c.statement, pointer(p, "statement"), "INFERENCE_UNREVIEWED", ids);
      out.add("DEPENDENCY_CLOSURE_UNPROVEN", pointer(p, "derivedFrom"), ids);
    } else {
      modelText(c.statement, pointer(p, "statement"), c.claimKind === "HISTORICAL_FACT" ? "FACT_TEXT_NOT_EXACT_QUOTE" : "UNREVIEWED_MODEL_TEXT", ids);
    }
    quotes.set(id, result);
    claimIssues.set(id, out.list.slice(first));
    return result;
  };

  // Static pass over every node, executed or not: an unexecuted branch can become visible on another path.
  const executed = new Set<string>();
  for (const s of runtime.steps) if (s.node !== null && s.error === null) executed.add(s.node);
  spec.graph.nodes.forEach((n, i) => {
    const before = out.list.length;
    const pp = pointer(pointer("/graph/nodes", i), "params");
    const params = n.params;
    if (n.type === "info-panel@1") {
      const heading = params.heading as string;
      if (!HEADING_CATALOG.includes(heading)) modelText(heading, pointer(pp, "heading"), "UNREVIEWED_MODEL_TEXT");
      for (const id of params.claimIds as string[]) claimSink(id);
    } else if (n.type === "compare-cards@1") {
      (params.rows as { label: string; leftClaimId: string | null; rightClaimId: string | null }[]).forEach((r, j) => {
        if (!ROW_LABEL_CATALOG.includes(r.label)) modelText(r.label, pointer(pointer(pointer(pp, "rows"), j), "label"), "UNREVIEWED_MODEL_TEXT");
        for (const cid of [r.leftClaimId, r.rightClaimId]) if (cid !== null) claimSink(cid);
      });
    } else if (n.type === "sequence-encoder@1") {
      const id = params.modelClaimId as string;
      const k = claimIndex.get(id) as number;
      modelText(spec.claims[k].statement, pointer(pointer("/claims", k), "statement"), "EDUCATIONAL_MODEL_UNREVIEWED", { claimId: id });
    } else if (n.type === "research-task@1") {
      (params.questions as { text: string; unknownClaimId: string }[]).forEach((q, j) => {
        const qp = pointer(pointer(pp, "questions"), j);
        modelText(q.text, pointer(qp, "text"), "UNREVIEWED_MODEL_TEXT");
        out.add("DEPENDENCY_CLOSURE_UNPROVEN", pointer(qp, "unknownClaimId"), { claimId: q.unknownClaimId });
        claimSink(q.unknownClaimId);
      });
      (params.suggestedEvidence as string[]).forEach((t, j) => modelText(t, pointer(pointer(pp, "suggestedEvidence"), j), "UNREVIEWED_MODEL_TEXT"));
    } else {
      out.add("UNKNOWN_OUTPUT_KIND", pointer(pointer("/graph/nodes", i), "type")); // unreachable after B1/B2
    }
    if (!executed.has(n.id) && out.list.length > before) out.add("UNEXECUTED_NODE_UNRESOLVED", pointer("/graph/nodes", i));
  });
  if (out.list.length > 0) return [];

  // Dynamic pass: the executed steps of the genuine run become typed blocks of system copy and exact quotes.
  const label = (id: string): string => (entries.get(id) as SourceEntry).label;
  const blocks: Block[] = [];
  const push = (b: Record<string, unknown>): void => {
    blocks.push({ ...b, digest: canonicalSha256({ ...digestBase, block: b }) } as Block);
  };
  const text = (kind: "notice" | "step" | "heading", t: string): void => push({ kind, display: { text: t } });
  text("notice", SYSTEM_COPY.BANNER);
  text("notice", SYSTEM_COPY.DEMO_NOTICE);
  for (const step of runtime.steps) {
    if (step.event === "user:start") {
      text("step", SYSTEM_COPY.STEP_START);
      continue;
    }
    const o = step.output;
    if (step.error !== null || o === null) {
      text("step", SYSTEM_COPY.STEP_NOT_ACCEPTED);
      continue;
    }
    if (o.type === "info-panel") {
      text("step", SYSTEM_COPY.STEP_READ);
      text("heading", HEADING_CATALOG.find((h) => h === o.heading) as string);
      for (const item of o.items as { claimId: string }[]) {
        const q = quotes.get(item.claimId) as { quote: string; binding: Binding };
        push({
          kind: "source-quote",
          display: { sourceLabel: label(q.binding.sourceId), quote: q.quote, evidenceLabel: SYSTEM_COPY.QUOTE_EVIDENCE },
          evidence: SOURCE_QUOTE_PRESENT, binding: q.binding,
        });
      }
    } else if (o.type === "compare-cards") {
      text("step", SYSTEM_COPY.STEP_COMPARE);
      text("heading", SYSTEM_COPY.HEADING_COMPARE);
      for (const row of o.rows as { label: string; left: { claimId: string | null }; right: { claimId: string | null } }[]) {
        const side = (cell: { claimId: string | null }) => (cell.claimId === null ? null : (quotes.get(cell.claimId) as { quote: string; binding: Binding }));
        const l = side(row.left);
        const r = side(row.right);
        push({
          kind: "comparison-row",
          display: {
            label: ROW_LABEL_CATALOG.find((x) => x === row.label) as string,
            leftSourceLabel: label(o.leftSourceId as string), rightSourceLabel: label(o.rightSourceId as string),
            left: l === null ? SYSTEM_COPY.NO_CLAIM : l.quote, right: r === null ? SYSTEM_COPY.NO_CLAIM : r.quote,
            evidenceLabel: SYSTEM_COPY.QUOTE_EVIDENCE,
          },
          evidence: SOURCE_QUOTE_PRESENT, binding: { left: l === null ? null : l.binding, right: r === null ? null : r.binding },
        });
      }
    } else {
      out.add("UNKNOWN_OUTPUT_KIND", pointer(pointer("/runtime/steps", step.index), "output")); // held by the static pass
    }
  }

  // Final display check and bounds on what a renderer would receive (textContent only).
  let bytes = 0;
  blocks.forEach((b, i) => {
    for (const s of Object.values(b.display)) {
      bytes += Buffer.byteLength(s, "utf8");
      if (unsafeTextReason(s) !== null || hasInvisibleChar(s)) out.add("UNSAFE_DISPLAY_TEXT", pointer("/blocks", i));
      if (hasInternalId(s)) out.add("INTERNAL_ID_IN_DISPLAY", pointer("/blocks", i));
    }
  });
  if (blocks.length > LIMITS.maxBlocks || bytes > LIMITS.displayBytes) out.add("OUTPUT_BOUND_EXCEEDED", "/blocks");
  return blocks;
}

const severityRank = (k: OutputKind): number => (k === "BLOCKED" ? 2 : k === "NEEDS_REVIEW" ? 1 : 0);

/**
 * Build the typed visitor view for one genuine B1/B2/B3 result. Input (all read once, as one bounded copy):
 * { spec, snapshot, script, validation, runtime, register, context }. `validation` and `runtime` are what the caller
 * got from validate() and run(); they are re-derived and must match byte for byte. Never throws on hostile input.
 */
export function adaptVisitorOutput(input: unknown): VisitorOutput {
  const out = new Issues();
  const pendingMap = new Map<string, Pending>();
  let context: { language: string; ageBand: string } | null = null;
  let blocks: Block[] = [];
  let sourceDigest: string | null = null;
  const bindings: VisitorOutput["bindings"] = {
    specSha256: null, snapshotSha256: null, validationReportSha256: null, runtimeResultSha256: null,
    scriptSha256: null, registerSha256: null, contextSha256: null,
  };

  const finish = (): VisitorOutput => {
    const unique = new Map<string, OutputIssue>();
    for (const i of out.list) unique.set(`${i.path}\u0000${i.code}`, i);
    const issues = [...unique.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    const kind: OutputKind = issues.reduce<OutputKind>((k, i) => (severityRank(i.severity) > severityRank(k) ? i.severity : k), "DEMO_PREVIEW");
    const pending = [...pendingMap.values()].sort((a, b) => (a.sink < b.sink ? -1 : a.sink > b.sink ? 1 : a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
    const body = {
      policyVersion: POLICY_VERSION,
      adapterVersion: ADAPTER_VERSION,
      kind,
      reviewMode: "DEMO_SIMULATION" as const,
      demoSimulation: true as const,
      publishable: false as const,
      historicalTruthVerified: false as const,
      context,
      blocks: kind === "DEMO_PREVIEW" ? blocks : [],
      pending,
      issues,
      codes: [...new Set(issues.map((i) => i.code))].sort(),
      bindings,
      sourceDigest,
    };
    return { ...body, outputDigest: canonicalSha256(body) };
  };

  // 1. One bounded single-read copy of everything the caller handed over (B5.1 detachment, "readOnce").
  const copy = stableCanonicalCopy(input);
  if (copy === undefined || !isPlainObject(copy)) {
    out.add("INPUT_NOT_CANONICAL", "");
    return finish();
  }
  if (Buffer.byteLength(canonicalize(copy), "utf8") > LIMITS.inputCanonicalBytes) {
    out.add("INPUT_BOUND_EXCEEDED", "");
    return finish();
  }
  closed(copy, INPUT_KEYS, "", "UNKNOWN_INPUT_FIELD", out);
  for (const k of INPUT_KEYS) if (!Object.hasOwn(copy, k)) out.add("INPUT_INCOMPLETE", pointer("", k));
  if (INPUT_KEYS.some((k) => !Object.hasOwn(copy, k))) return finish();
  const ctx = checkContext(copy.context, out);
  if (ctx === null) return finish();
  context = { language: ctx.language, ageBand: ctx.ageBand };
  bindings.contextSha256 = canonicalSha256(ctx);
  if (ctx.mode !== "STANDARD") {
    out.add("MODE_NOT_PREVIEWABLE", "/context/mode");
    return finish();
  }

  // 2. Re-derive B2 on the copy; the supplied report must be the same bytes. Never upgrade a non-VALID verdict.
  const fresh = validate(copy.spec, copy.snapshot, { mode: ctx.mode });
  bindings.specSha256 = fresh.specSha256;
  bindings.snapshotSha256 = fresh.snapshotSha256;
  bindings.validationReportSha256 = fresh.reportSha256;
  bindings.registerSha256 = canonicalSha256(copy.register);
  bindings.scriptSha256 = hashOrNull(copy.script);
  if (fresh.snapshotSha256 !== null) {
    sourceDigest = canonicalSha256({ policyVersion: POLICY_VERSION, snapshotSha256: fresh.snapshotSha256, registerSha256: bindings.registerSha256 });
  }
  checkForgedFlags(copy.validation, "/validation", out);
  if (canonicalize(copy.validation) !== canonicalize(fresh)) out.add("VALIDATION_REPORT_MISMATCH", "/validation");
  if (fresh.verdict !== "VALID") out.add("VALIDATION_NOT_VALID", "/validation/verdict");

  // 3. Re-derive B3 with the fresh report; the supplied result must be the same bytes and inside the allowlist.
  const freshRun = run(copy.spec, copy.snapshot, copy.script, { mode: ctx.mode, validation: fresh });
  bindings.runtimeResultSha256 = freshRun.resultSha256;
  checkRuntimeShape(copy.runtime, "/runtime", out);
  checkForgedFlags(copy.runtime, "/runtime", out);
  if (canonicalize(copy.runtime) !== canonicalize(freshRun)) out.add("RUNTIME_RESULT_MISMATCH", "/runtime");
  if (fresh.verdict === "VALID" && freshRun.error !== null) out.add("RUNTIME_REFUSED", "/runtime/error");
  if (fresh.verdict === "VALID" && freshRun.error === null) checkRuntimeShape(freshRun, "/runtime", out);

  // 4. Trusted register, prepared context and source baseline.
  const register = checkRegister(copy.register, out);
  if (out.blocked() || register === null || fresh.verdict !== "VALID" || freshRun.error !== null) return finish();
  const spec = copy.spec as unknown as Spec;
  if (register.context.language !== ctx.language || spec.plan.audience.language !== ctx.language) out.add("LANGUAGE_CONTEXT_MISMATCH", "/context/language");
  if (register.context.ageBand !== ctx.ageBand || spec.plan.audience.ageBand !== ctx.ageBand) out.add("AUDIENCE_CONTEXT_MISMATCH", "/context/ageBand");
  if (fresh.snapshotSha256 !== register.baseline.snapshotSha256) {
    // Which nodes depend on the changed record cannot be proven, so the whole experience goes back to review.
    out.add("SOURCE_CHANGED_SINCE_BASELINE", "/register/baseline/snapshotSha256");
    out.add("DEPENDENCY_CLOSURE_UNPROVEN", "/graph");
  }

  // 5. Sink policy and typed blocks.
  const assets = new Map<string, Asset>((copy.snapshot as { assets: Asset[] }).assets.map((a) => [a.id, a]));
  const digestBase = { policyVersion: POLICY_VERSION, context, specSha256: fresh.specSha256, sourceDigest };
  const addPending = (sink: string, reason: string, text: string): void => {
    const textSha256 = sha256Hex(text);
    pendingMap.set(`${sink}\u0000${reason}`, {
      sink, reason, textSha256,
      reviewDigest: canonicalSha256({ policyVersion: POLICY_VERSION, sink, reason, textSha256, context, specSha256: fresh.specSha256, sourceDigest }),
    });
  };
  blocks = evaluate(spec, assets, register, freshRun, out, addPending, digestBase);
  return finish();
}
