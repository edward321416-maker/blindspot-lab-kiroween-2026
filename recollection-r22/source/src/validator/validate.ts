// B2 evidence-bound semantic validator. requirements.md R3, design.md §3–5, ADR-0003.
// Input: an untrusted ExperienceSpec (or its text) and a trusted, system-owned SourceSnapshot.
// Output: a deterministic ValidationResult. B2 never executes primitives, never fetches, never writes,
// never creates approval or publication records, and never certifies historical truth.
import { canonicalize, canonicalSha256, isPlainObject, JcsError, pointer, sha256Hex } from "../contract/jcs.ts";
import { parseJsonText, validateSnapshotContract, validateSpecContract } from "../contract/spec.ts";
import type { Issue, Mode } from "../contract/spec.ts";
import { detachJsonLike } from "./detach.ts";
import type { Detached } from "./detach.ts";
import { unsafeTextReason } from "./unsafe-text.ts";

export const VALIDATOR_VERSION = "b2-1";
export type Verdict = "VALID" | "REJECTED" | "BLOCKED" | "NEEDS_MORE_EVIDENCE";
export type Severity = "REJECTED" | "BLOCKED" | "NEEDS_MORE_EVIDENCE";

/** Codes added by B2. Every B1 contract code, and any code not listed here, is REJECTED. */
export const SEMANTIC_CODES: Readonly<Record<string, Severity>> = {
  SOURCE_HASH_MISMATCH: "REJECTED",
  INVALID_REFERENCE: "REJECTED",
  CLAIM_KIND_MISMATCH: "REJECTED",
  CLAIM_SOURCE_MISMATCH: "REJECTED",
  GRAPH_INVALID: "REJECTED",
  UNSAFE_TEXT: "REJECTED",
  INFERENCE_CYCLE: "REJECTED",
  RIGHTS_NOT_ALLOWLISTED: "BLOCKED",
  RIGHTS_CONTRADICTORY: "BLOCKED",
  RIGHTS_EVIDENCE_UNRECOGNIZED: "BLOCKED",
  MISSING_SOURCE: "NEEDS_MORE_EVIDENCE",
  MISSING_LOCATOR: "NEEDS_MORE_EVIDENCE",
  LOCATOR_QUOTE_MISMATCH: "NEEDS_MORE_EVIDENCE",
  UNSUPPORTED_INFERENCE: "NEEDS_MORE_EVIDENCE",
};

export interface ValidationIssue {
  code: string;
  severity: Severity;
  /** JSON Pointer into the spec, or "#snapshot" + pointer into the snapshot. */
  path: string;
  claimId?: string;
  sourceId?: string;
}

export interface ValidationResult {
  validatorVersion: string;
  mode: Mode;
  verdict: Verdict;
  codes: string[];
  issues: ValidationIssue[];
  specSha256: string | null;
  snapshotSha256: string | null;
  status: { syntaxValid: boolean; sourceBound: boolean; rightsCleared: boolean; historicallyVerified: false };
  publishable: false;
  publishBlockers: string[];
  /** SHA-256 of the canonical result without this field. Proves output integrity, not museum accuracy. */
  reportSha256: string;
}

const LICENSE_ALLOWLIST: ReadonlySet<string> = new Set(["CC0-1.0", "PDM-1.0"]);
const LICENSE_RIGHTS_URI: Readonly<Record<string, string>> = {
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "PDM-1.0": "https://creativecommons.org/publicdomain/mark/1.0/",
};
const SYNTHETIC_RIGHTS_URI = "urn:recollection:synthetic:test-input-only";
const RESTRICTIVE_RIGHTS_URI = /^https?:\/\/rightsstatements\.org\/vocab\/(?:InC|NoC|CNE|UND|NKC)/i;
const PRIMITIVE_EVENT: Readonly<Record<string, string>> = {
  "info-panel@1": "read",
  "compare-cards@1": "compared",
  "sequence-encoder@1": "encoded",
  "research-task@1": "completed",
};
export const SNAPSHOT_MAX_CANONICAL_BYTES = 262_144;
const EVIDENCE_CODES: ReadonlySet<string> = new Set([
  "SOURCE_HASH_MISMATCH", "INVALID_REFERENCE", "CLAIM_KIND_MISMATCH", "CLAIM_SOURCE_MISMATCH", "INFERENCE_CYCLE",
  "MISSING_SOURCE", "MISSING_LOCATOR", "LOCATOR_QUOTE_MISMATCH", "UNSUPPORTED_INFERENCE",
]);

interface Locator { field: string; start: number; end: number; quoteSha256: string }
interface Claim { id: string; statement: string; claimKind: string; sourceId?: string; locator?: Locator; derivedFrom?: string[] }
interface Asset { id: string; provider: string; license: string; rightsUri: string; content: Record<string, string>; sha256: string }
interface Node { id: string; type: string; params: Record<string, unknown> }
interface Spec {
  claims: Claim[];
  plan: {
    learningObjective: { statement: string };
    objects: string[];
    refusals: { requestedCapability: string; missingClaimIds: string[]; safeAlternative: string }[];
  };
  graph: {
    nodes: Node[];
    edges: unknown[];
    stateMachine: { states: string[]; initial: string; terminal: string[]; transitions: { from: string; event: string; to: string }[] };
  };
}

export function severityOf(code: string): Severity {
  return SEMANTIC_CODES[code] ?? "REJECTED";
}

const SNAP = "#snapshot";

class Collector {
  readonly issues: ValidationIssue[] = [];
  add(code: string, path: string, ids: { claimId?: string; sourceId?: string } = {}): void {
    const issue: ValidationIssue = { code, severity: severityOf(code), path };
    if (ids.claimId !== undefined) issue.claimId = ids.claimId;
    if (ids.sourceId !== undefined) issue.sourceId = ids.sourceId;
    this.issues.push(issue);
  }
  addContract(issues: Issue[], prefix: string): void {
    for (const i of issues) this.add(i.code, prefix + i.path);
  }
}

/** UTF-16 offsets into trusted content; the quote is hashed as UTF-8. Resolving proves presence, not truth. */
function locatorResolves(loc: Locator, asset: Asset): boolean {
  if (!Object.hasOwn(asset.content, loc.field)) return false;
  const text = asset.content[loc.field];
  if (typeof text !== "string" || loc.start >= loc.end || loc.end > text.length) return false;
  const quote = text.slice(loc.start, loc.end);
  return quote.isWellFormed() && sha256Hex(quote) === loc.quoteSha256;
}

function rightsIssue(a: Asset): string | null {
  if (!LICENSE_ALLOWLIST.has(a.license)) return "RIGHTS_NOT_ALLOWLISTED";
  if (a.rightsUri === SYNTHETIC_RIGHTS_URI) return a.provider === "SYNTHETIC_FIXTURE" ? null : "RIGHTS_EVIDENCE_UNRECOGNIZED";
  if (a.rightsUri === LICENSE_RIGHTS_URI[a.license]) return null;
  if (Object.values(LICENSE_RIGHTS_URI).includes(a.rightsUri) || RESTRICTIVE_RIGHTS_URI.test(a.rightsUri)) return "RIGHTS_CONTRADICTORY";
  return "RIGHTS_EVIDENCE_UNRECOGNIZED"; // inert metadata: never dereferenced
}

/** Semantic checks on a B1-valid spec and an integrity-checked snapshot. */
function semantic(spec: Spec, assetsList: Asset[], out: Collector): void {
  const assets = new Map<string, Asset>();
  const assetIndex = new Map<string, number>();
  assetsList.forEach((a, i) => {
    assets.set(a.id, a);
    assetIndex.set(a.id, i);
  });
  const claims = new Map<string, Claim>();
  const claimIndex = new Map<string, number>();
  spec.claims.forEach((c, i) => {
    claims.set(c.id, c);
    claimIndex.set(c.id, i);
  });
  const referenced = new Set<string>();
  const refSource = (id: string, path: string): Asset | undefined => {
    const a = assets.get(id);
    if (a === undefined) out.add("INVALID_REFERENCE", path, { sourceId: id });
    else referenced.add(id);
    return a;
  };
  const refClaim = (id: string, path: string): Claim | undefined => {
    const c = claims.get(id);
    if (c === undefined) out.add("INVALID_REFERENCE", path, { claimId: id });
    return c;
  };
  const text = (s: string, path: string): void => {
    if (unsafeTextReason(s) !== null) out.add("UNSAFE_TEXT", path);
  };

  // Claims: kind rules, sources, locators.
  const weak = new Set<string>(); // claims whose own evidence is insufficient (NEEDS_MORE_EVIDENCE level)
  spec.claims.forEach((c, i) => {
    const p = pointer("/claims", i);
    const ids = { claimId: c.id };
    text(c.statement, pointer(p, "statement"));
    const has = (k: string): boolean => Object.hasOwn(c, k);
    if (c.claimKind === "HISTORICAL_FACT" || c.claimKind === "EDUCATIONAL_MODEL") {
      if (has("derivedFrom")) out.add("CLAIM_KIND_MISMATCH", pointer(p, "derivedFrom"), ids);
      if (c.sourceId === undefined) {
        out.add("MISSING_SOURCE", p, ids);
        weak.add(c.id);
        return;
      }
      const asset = refSource(c.sourceId, pointer(p, "sourceId"));
      if (asset === undefined) return; // locator check skipped (design.md §3)
      if (c.locator === undefined) {
        if (c.claimKind === "HISTORICAL_FACT") {
          out.add("MISSING_LOCATOR", p, ids);
          weak.add(c.id);
        }
        return;
      }
      if (!locatorResolves(c.locator, asset)) {
        out.add("LOCATOR_QUOTE_MISMATCH", pointer(p, "locator"), { claimId: c.id, sourceId: asset.id });
        weak.add(c.id);
      }
    } else if (c.claimKind === "INFERENCE") {
      if (has("sourceId") || has("locator")) out.add("CLAIM_KIND_MISMATCH", p, ids);
    } else if (has("sourceId") || has("locator") || has("derivedFrom")) {
      out.add("CLAIM_KIND_MISMATCH", p, ids); // UNKNOWN carries no evidence of its own
    }
  });

  // Inferences: support must exist, must not be UNKNOWN or weak, and must not be circular (bounded DFS).
  const state = new Map<string, "visiting" | "ok" | "weak" | "cycle">();
  const resolve = (id: string): "ok" | "weak" | "cycle" => {
    const c = claims.get(id) as Claim;
    if (c.claimKind === "UNKNOWN") return "weak";
    if (c.claimKind !== "INFERENCE") return weak.has(id) ? "weak" : "ok";
    const memo = state.get(id);
    if (memo === "visiting") return "cycle";
    if (memo !== undefined) return memo;
    state.set(id, "visiting");
    const p = pointer("/claims", claimIndex.get(id) as number);
    const supports = c.derivedFrom ?? [];
    let isWeak = supports.length === 0;
    let isCycle = false;
    supports.forEach((s, j) => {
      if (!claims.has(s)) {
        out.add("INVALID_REFERENCE", pointer(pointer(p, "derivedFrom"), j), { claimId: id });
        return;
      }
      const r = s === id ? "cycle" : resolve(s);
      if (r === "cycle") isCycle = true;
      else if (r === "weak") isWeak = true;
    });
    let result: "ok" | "weak" | "cycle" = "ok";
    if (isCycle) {
      out.add("INFERENCE_CYCLE", pointer(p, "derivedFrom"), { claimId: id });
      result = "cycle";
    } else if (isWeak) {
      out.add("UNSUPPORTED_INFERENCE", pointer(p, "derivedFrom"), { claimId: id });
      result = "weak";
    }
    state.set(id, result);
    return result;
  };
  for (const c of spec.claims) if (c.claimKind === "INFERENCE") resolve(c.id);

  // Plan.
  const plan = spec.plan;
  plan.objects.forEach((id, i) => refSource(id, pointer("/plan/objects", i)));
  text(plan.learningObjective.statement, "/plan/learningObjective/statement");
  plan.refusals.forEach((r, i) => {
    const p = pointer("/plan/refusals", i);
    text(r.requestedCapability, pointer(p, "requestedCapability"));
    text(r.safeAlternative, pointer(p, "safeAlternative"));
    r.missingClaimIds.forEach((id, j) => refClaim(id, pointer(pointer(p, "missingClaimIds"), j)));
  });
  const inPlan = new Set(plan.objects);

  // Graph nodes and primitive parameters.
  const nodeEvent = new Map<string, string>();
  spec.graph.nodes.forEach((n, i) => {
    const p = pointer("/graph/nodes", i);
    const pp = pointer(p, "params");
    if (nodeEvent.has(n.id)) out.add("GRAPH_INVALID", pointer(p, "id"));
    else nodeEvent.set(n.id, PRIMITIVE_EVENT[n.type]);
    const params = n.params;
    if (n.type === "info-panel@1") {
      text(params.heading as string, pointer(pp, "heading"));
      (params.claimIds as string[]).forEach((id, j) => refClaim(id, pointer(pointer(pp, "claimIds"), j)));
    } else if (n.type === "compare-cards@1") {
      const left = params.leftSourceId as string;
      const right = params.rightSourceId as string;
      for (const [side, id] of [["leftSourceId", left], ["rightSourceId", right]] as const) {
        refSource(id, pointer(pp, side));
        if (!inPlan.has(id)) out.add("INVALID_REFERENCE", pointer(pp, side), { sourceId: id });
      }
      if (left === right) out.add("GRAPH_INVALID", pointer(pp, "rightSourceId"));
      (params.rows as { label: string; leftClaimId: string | null; rightClaimId: string | null }[]).forEach((row, j) => {
        const rp = pointer(pointer(pp, "rows"), j);
        text(row.label, pointer(rp, "label"));
        for (const [key, sideSource] of [["leftClaimId", left], ["rightClaimId", right]] as const) {
          const cid = row[key];
          if (cid === null) continue;
          const c = refClaim(cid, pointer(rp, key));
          if (c === undefined || c.claimKind === "UNKNOWN") continue;
          if (c.claimKind !== "HISTORICAL_FACT") out.add("CLAIM_KIND_MISMATCH", pointer(rp, key), { claimId: cid });
          else if (c.sourceId !== sideSource) out.add("CLAIM_SOURCE_MISMATCH", pointer(rp, key), { claimId: cid, sourceId: sideSource });
        }
      });
    } else if (n.type === "sequence-encoder@1") {
      const tableSourceId = params.tableSourceId as string;
      refSource(tableSourceId, pointer(pp, "tableSourceId"));
      const c = refClaim(params.modelClaimId as string, pointer(pp, "modelClaimId"));
      if (c !== undefined) {
        if (c.claimKind !== "EDUCATIONAL_MODEL") out.add("CLAIM_KIND_MISMATCH", pointer(pp, "modelClaimId"), { claimId: c.id });
        else if (c.sourceId !== tableSourceId) out.add("CLAIM_SOURCE_MISMATCH", pointer(pp, "modelClaimId"), { claimId: c.id, sourceId: tableSourceId });
      }
    } else if (n.type === "research-task@1") {
      (params.questions as { text: string; unknownClaimId: string }[]).forEach((q, j) => {
        const qp = pointer(pointer(pp, "questions"), j);
        text(q.text, pointer(qp, "text"));
        const c = refClaim(q.unknownClaimId, pointer(qp, "unknownClaimId"));
        if (c !== undefined && c.claimKind !== "UNKNOWN") out.add("CLAIM_KIND_MISMATCH", pointer(qp, "unknownClaimId"), { claimId: c.id });
      });
      (params.suggestedEvidence as string[]).forEach((s, j) => text(s, pointer(pointer(pp, "suggestedEvidence"), j)));
    }
  });

  // No D1-BUILD primitive has an input port, so every edge is invalid (design.md §3).
  spec.graph.edges.forEach((_, i) => out.add("GRAPH_INVALID", pointer("/graph/edges", i)));

  // State machine: unique states, known endpoints, matching events, no ambiguous (from, event) pair,
  // every state reachable, a reachable terminal. Cycles are allowed; the runtime bounds them with STEP_LIMIT.
  const sm = spec.graph.stateMachine;
  const states = new Set<string>();
  sm.states.forEach((s, i) => {
    if (states.has(s)) out.add("GRAPH_INVALID", pointer("/graph/stateMachine/states", i));
    states.add(s);
  });
  if (!states.has(sm.initial)) out.add("GRAPH_INVALID", "/graph/stateMachine/initial");
  const terminal = new Set<string>();
  sm.terminal.forEach((s, i) => {
    if (!states.has(s) || terminal.has(s)) out.add("GRAPH_INVALID", pointer("/graph/stateMachine/terminal", i));
    terminal.add(s);
  });
  const adjacency = new Map<string, string[]>();
  const pairs = new Set<string>();
  sm.transitions.forEach((t, i) => {
    const p = pointer("/graph/stateMachine/transitions", i);
    let ok = states.has(t.from) && states.has(t.to);
    if (t.event !== "user:start") {
      const dot = t.event.indexOf(".");
      const nodeId = t.event.slice(0, dot);
      if (!nodeEvent.has(nodeId) || nodeEvent.get(nodeId) !== t.event.slice(dot + 1)) ok = false;
    }
    const pair = `${t.from}\u0000${t.event}`;
    if (pairs.has(pair)) ok = false;
    pairs.add(pair);
    if (!ok) {
      out.add("GRAPH_INVALID", p);
      return;
    }
    const list = adjacency.get(t.from) ?? [];
    list.push(t.to);
    adjacency.set(t.from, list);
  });
  if (states.has(sm.initial)) {
    const reached = new Set<string>([sm.initial]);
    const queue = [sm.initial];
    while (queue.length > 0) {
      const s = queue.shift() as string;
      for (const next of adjacency.get(s) ?? []) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    sm.states.forEach((s, i) => {
      if (!reached.has(s)) out.add("GRAPH_INVALID", pointer("/graph/stateMachine/states", i));
    });
    if (![...terminal].some((s) => reached.has(s))) out.add("GRAPH_INVALID", "/graph/stateMachine/terminal");
  }

  // Rights: only referenced assets; evaluated per asset, license string plus rights evidence.
  for (const id of [...referenced].sort()) {
    const a = assets.get(id) as Asset;
    const code = rightsIssue(a);
    if (code !== null) out.add(code, `${SNAP}${pointer("/assets", assetIndex.get(id) as number)}`, { sourceId: id });
  }
}

function blockersFor(snapshot: unknown, mode: Mode): string[] {
  const b = new Set<string>(["D1_BUILD_NO_PUBLISHER"]);
  if (mode === "UNIT_SMOKE") b.add("UNIT_SMOKE_MODE");
  if (isPlainObject(snapshot) && Array.isArray(snapshot.assets)) {
    for (const a of snapshot.assets) if (isPlainObject(a) && a.provider === "SYNTHETIC_FIXTURE") b.add("SYNTHETIC_FIXTURE_NOT_PUBLISHABLE");
  }
  return [...b].sort();
}

function build(mode: Mode, out: Collector, specSha256: string | null, snapshotSha256: string | null, blockers: string[],
  syntaxValid: boolean, semanticsRan: boolean): ValidationResult {
  const unique = new Map<string, ValidationIssue>();
  for (const i of out.issues) unique.set(`${i.path}\u0000${i.code}`, i);
  const issues = [...unique.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const codes = [...new Set(issues.map((i) => i.code))].sort();
  const severities = new Set(issues.map((i) => i.severity));
  const verdict: Verdict = severities.has("REJECTED") ? "REJECTED" : severities.has("BLOCKED") ? "BLOCKED"
    : severities.has("NEEDS_MORE_EVIDENCE") ? "NEEDS_MORE_EVIDENCE" : "VALID";
  const body = {
    validatorVersion: VALIDATOR_VERSION,
    mode,
    verdict,
    codes,
    issues,
    specSha256,
    snapshotSha256,
    status: {
      syntaxValid,
      sourceBound: semanticsRan && !issues.some((i) => EVIDENCE_CODES.has(i.code)),
      rightsCleared: semanticsRan && !issues.some((i) => i.severity === "BLOCKED"),
      historicallyVerified: false as const,
    },
    publishable: false as const,
    publishBlockers: blockers,
  };
  return { ...body, reportSha256: canonicalSha256(body) };
}

function run(spec: unknown, specParseIssues: Issue[], input: Detached, mode: Mode): ValidationResult {
  if (mode !== "STANDARD" && mode !== "UNIT_SMOKE") throw new TypeError("mode must be STANDARD or UNIT_SMOKE");
  const out = new Collector();
  const snapshot = input.ok ? input.value : undefined;
  const blockers = blockersFor(snapshot, mode);

  // 0. B5.1: the snapshot could not be copied as plain data (accessor, throwing trap or over the size bound).
  if (!input.ok) {
    out.addContract(input.issues, SNAP);
    return build(mode, out, null, null, blockers, false, false);
  }

  // 1. Snapshot structure and integrity first; any failure short-circuits (design.md §5).
  const sc = validateSnapshotContract(snapshot);
  if (!sc.ok) {
    out.addContract(sc.issues, SNAP);
    return build(mode, out, null, null, blockers, false, false);
  }
  let snapshotSha256: string;
  try {
    const canonical = canonicalize(snapshot);
    if (Buffer.byteLength(canonical, "utf8") > SNAPSHOT_MAX_CANONICAL_BYTES) {
      out.add("BOUND_EXCEEDED", SNAP);
      return build(mode, out, null, null, blockers, false, false);
    }
    snapshotSha256 = sha256Hex(canonical);
  } catch (e) {
    if (!(e instanceof JcsError)) throw e;
    out.add(e.code, SNAP + e.path);
    return build(mode, out, null, null, blockers, false, false);
  }
  const assets = (snapshot as { assets: Asset[] }).assets;
  assets.forEach((a, i) => {
    if (canonicalSha256(a.content) !== a.sha256) out.add("SOURCE_HASH_MISMATCH", `${SNAP}${pointer(pointer("/assets", i), "sha256")}`, { sourceId: a.id });
  });
  if (out.issues.length > 0) return build(mode, out, null, snapshotSha256, blockers, false, false);

  // 2. B1 structural contract (unsupported schemaVersion short-circuits inside it).
  if (specParseIssues.length > 0) {
    out.addContract(specParseIssues, "");
    return build(mode, out, null, snapshotSha256, blockers, false, false);
  }
  const contract = validateSpecContract(spec, { mode });
  if (!contract.ok) {
    out.addContract(contract.issues, "");
    return build(mode, out, contract.specSha256, snapshotSha256, blockers, false, false);
  }

  // 3. Semantics only on a B1-valid spec.
  semantic(spec as Spec, assets, out);
  return build(mode, out, contract.specSha256, snapshotSha256, blockers, true, true);
}

/**
 * Validate a parsed spec against a trusted snapshot. `mode` comes only from the trusted harness.
 * B5.1 (ADR-0006): both inputs are first copied once into detached plain data; every check and every hash in the
 * report is computed from those copies, so one report always describes one input snapshot.
 */
export function validate(spec: unknown, snapshot: unknown, options: { mode: Mode }): ValidationResult {
  const mode = options.mode;
  if (mode !== "STANDARD" && mode !== "UNIT_SMOKE") throw new TypeError("mode must be STANDARD or UNIT_SMOKE");
  const s = detachJsonLike(spec);
  return run(s.ok ? s.value : undefined, s.ok ? [] : s.issues, detachJsonLike(snapshot), mode);
}

/** Validate untrusted spec text (duplicate keys, non-integral literals and size are checked before parsing). */
export function validateText(specText: string, snapshot: unknown, options: { mode: Mode }): ValidationResult {
  const mode = options.mode;
  if (mode !== "STANDARD" && mode !== "UNIT_SMOKE") throw new TypeError("mode must be STANDARD or UNIT_SMOKE");
  const parsed = parseJsonText(specText); // fresh plain data owned by the validator
  return run(parsed.value, parsed.issues, detachJsonLike(snapshot), mode);
}
