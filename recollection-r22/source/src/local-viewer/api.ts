// D2-V0 preview API (ADR-0008). Pure: strict request parsing, a guard that re-checks every B5.2 output before it
// leaves the process, and the browser response with its own digest. No I/O, clock, randomness or dynamic code.
import { canonicalSha256, isPlainObject, sha256Hex } from "../contract/jcs.ts";
import { parseJsonText } from "../contract/spec.ts";
import { ADAPTER_VERSION, ISSUE_SEVERITY, POLICY_VERSION, SOURCE_QUOTE_PRESENT, SYSTEM_COPY } from "../output-policy/adapter.ts";
import type { VisitorOutput } from "../output-policy/adapter.ts";
import { unsafeTextReason } from "../validator/unsafe-text.ts";
import { isScenarioId } from "./scenarios.ts";
import type { ScenarioId, ScenarioRun } from "./scenarios.ts";

export const API_VERSION = "d2-v0-1";
export const MAX_BODY_BYTES = 1024;
export const GUARD_CODE = "VIEWER_GUARD_FAILED";

/** The only accepted body: {"scenarioId": <one of six>}. Duplicate keys, extra keys and any other value are refused. */
export function parsePreviewRequest(text: string): { ok: true; scenarioId: ScenarioId } | { ok: false; reason: string } {
  const parsed = parseJsonText(text);
  if (parsed.issues.length > 0) return { ok: false, reason: "INVALID_JSON" };
  const v = parsed.value;
  if (!isPlainObject(v)) return { ok: false, reason: "NOT_OBJECT" };
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== "scenarioId") return { ok: false, reason: "UNEXPECTED_FIELDS" };
  if (!isScenarioId(v.scenarioId)) return { ok: false, reason: "UNKNOWN_SCENARIO" };
  return { ok: true, scenarioId: v.scenarioId };
}

const BLOCK_KEYS: Readonly<Record<string, readonly string[]>> = {
  notice: ["text"], step: ["text"], heading: ["text"],
  "source-quote": ["sourceLabel", "quote", "evidenceLabel"],
  "comparison-row": ["label", "leftSourceLabel", "rightSourceLabel", "left", "right", "evidenceLabel"],
};
const HEX64 = /^[0-9a-f]{64}$/;
type Bind = { sourceId: string; field: string; start: number; end: number; quoteSha256: string } | null;

/** Re-check a B5.2 output against the exact trusted state it was computed from. Returns failure reasons (no text). */
export function guardOutput(r: ScenarioRun): string[] {
  const f: string[] = [];
  const o = r.output as unknown as Record<string, unknown>;
  const { outputDigest, ...body } = o;
  if (typeof outputDigest !== "string" || canonicalSha256(body) !== outputDigest) f.push("OUTPUT_DIGEST");
  if (o.policyVersion !== POLICY_VERSION || o.adapterVersion !== ADAPTER_VERSION) f.push("VERSION");
  if (o.reviewMode !== "DEMO_SIMULATION" || o.demoSimulation !== true || o.publishable !== false || o.historicalTruthVerified !== false) f.push("FLAGS");
  if (!["DEMO_PREVIEW", "NEEDS_REVIEW", "BLOCKED"].includes(o.kind as string)) f.push("KIND");
  const b = r.output.bindings;
  if (b.snapshotSha256 !== canonicalSha256(r.snapshot)) f.push("SNAPSHOT_HASH");
  if (b.registerSha256 !== canonicalSha256(r.register)) f.push("REGISTER_HASH");
  if (b.specSha256 !== null && b.specSha256 !== hashOrNull(r.spec)) f.push("SPEC_HASH");
  if (!r.output.codes.every((c) => Object.hasOwn(ISSUE_SEVERITY, c))) f.push("CODES");
  const blocks = r.output.blocks as unknown as Record<string, unknown>[];
  if (r.output.kind !== "DEMO_PREVIEW" && blocks.length !== 0) f.push("BLOCKS_WHEN_HELD");
  const system = new Set<string>(Object.values(SYSTEM_COPY));
  const labels = new Set<string>(r.register.sources.map((s) => s.label));
  const quoteOk = (q: unknown, bind: Bind): boolean => {
    if (bind === null) return false;
    const a = r.snapshot.assets.find((x) => x.id === bind.sourceId);
    const text = a?.content[bind.field];
    return typeof q === "string" && typeof text === "string" && text.slice(bind.start, bind.end) === q && sha256Hex(q) === bind.quoteSha256;
  };
  blocks.forEach((blk) => {
    const keys = BLOCK_KEYS[blk.kind as string];
    const d = blk.display as Record<string, unknown>;
    if (keys === undefined || !isPlainObject(d) || Object.keys(d).length !== keys.length || !keys.every((k) => typeof d[k] === "string")) {
      f.push("BLOCK_SHAPE");
      return;
    }
    if (typeof blk.digest !== "string" || !HEX64.test(blk.digest)) f.push("BLOCK_DIGEST");
    for (const k of keys) if (unsafeTextReason(d[k] as string) !== null) f.push("UNSAFE_TEXT");
    if (blk.kind === "source-quote") {
      if (blk.evidence !== SOURCE_QUOTE_PRESENT || !labels.has(d.sourceLabel as string) || d.evidenceLabel !== SYSTEM_COPY.QUOTE_EVIDENCE) f.push("UNTRUSTED_DISPLAY_TEXT");
      if (!quoteOk(d.quote, blk.binding as Bind)) f.push("QUOTE_NOT_SNAPSHOT_SLICE");
    } else if (blk.kind === "comparison-row") {
      const bind = blk.binding as { left: Bind; right: Bind };
      if (blk.evidence !== SOURCE_QUOTE_PRESENT || !system.has(d.label as string) || !labels.has(d.leftSourceLabel as string)
        || !labels.has(d.rightSourceLabel as string) || d.evidenceLabel !== SYSTEM_COPY.QUOTE_EVIDENCE) f.push("UNTRUSTED_DISPLAY_TEXT");
      for (const side of ["left", "right"] as const) {
        const ok = bind[side] === null ? d[side] === SYSTEM_COPY.NO_CLAIM : quoteOk(d[side], bind[side]);
        if (!ok) f.push("QUOTE_NOT_SNAPSHOT_SLICE");
      }
    } else if (!system.has(d.text as string)) {
      f.push("UNTRUSTED_DISPLAY_TEXT");
    }
  });
  return [...new Set(f)].sort();
}

const hashOrNull = (v: unknown): string | null => {
  try {
    return canonicalSha256(v);
  } catch {
    return null;
  }
};

/** Intake card values: trusted fixture data, and only fields whose rights are currently owned demo rights. */
const INTAKE: readonly { sourceId: string; statusField: string }[] = [
  { sourceId: "src:arc-01", statusField: "proposalStatus" },
  { sourceId: "src:arc-02", statusField: "serviceStatus" },
];
function intake(r: ScenarioRun) {
  return INTAKE.map(({ sourceId, statusField }) => {
    const a = r.snapshot.assets.find((x) => x.id === sourceId);
    const e = r.register.sources.find((x) => x.sourceId === sourceId);
    const owned = e !== undefined && e.status[e.status.length - 1] === "DEMO_OWNED";
    const shown = (field: string): string | null => {
      const v = a?.content[field];
      return owned && e?.textFields[field] === "DEMO_OWNED" && typeof v === "string" && unsafeTextReason(v) === null ? v : null;
    };
    return {
      label: e?.label ?? null, recordType: shown("recordType"), statusField, statusValue: shown(statusField),
      assetSha256: a?.sha256 ?? null, rights: e === undefined ? null : e.status[e.status.length - 1], rightsHistory: e === undefined ? [] : [...e.status],
    };
  });
}

export interface PreviewResponse {
  apiVersion: string;
  scenarioId: ScenarioId;
  kind: "DEMO_PREVIEW" | "NEEDS_REVIEW" | "BLOCKED";
  reviewMode: "DEMO_SIMULATION";
  demoSimulation: true;
  publishable: false;
  historicalTruthVerified: false;
  policyVersion: string;
  adapterVersion: string;
  blocks: { kind: string; display: Record<string, string>; evidence: string | null; digest: string }[];
  review: { blockedIssues: number; reviewIssues: number; codes: string[]; pendingSinks: string[]; guardFailures: string[] };
  sources: ReturnType<typeof intake>;
  evidence: Record<string, unknown>;
  responseDigest: string;
}

/** The browser payload. Model-written text never appears: only B5.2 blocks that passed the guard, codes and hashes. */
export function buildPreviewResponse(r: ScenarioRun, baseline: ScenarioRun): PreviewResponse {
  const failures = [...r.chainProblems, ...guardOutput(r)];
  const held = failures.length > 0;
  const o = r.output;
  const kind = held ? "BLOCKED" : o.kind;
  const ledger = (s: ScenarioRun): string | null => s.snapshot.assets.find((a) => a.id === "src:arc-02")?.sha256 ?? null;
  const body = {
    apiVersion: API_VERSION,
    scenarioId: r.scenarioId,
    kind,
    reviewMode: "DEMO_SIMULATION" as const,
    demoSimulation: true as const,
    publishable: false as const,
    historicalTruthVerified: false as const,
    policyVersion: o.policyVersion,
    adapterVersion: o.adapterVersion,
    blocks: held || kind !== "DEMO_PREVIEW" ? [] : o.blocks.map((b) => ({
      kind: b.kind, display: { ...(b.display as Record<string, string>) }, evidence: "evidence" in b ? b.evidence : null, digest: b.digest,
    })),
    review: {
      blockedIssues: held ? 1 : o.issues.filter((i) => i.severity === "BLOCKED").length,
      reviewIssues: held ? 0 : o.issues.filter((i) => i.severity === "NEEDS_REVIEW").length,
      codes: held ? [GUARD_CODE] : [...o.codes],
      pendingSinks: held ? [] : o.pending.map((p) => p.sink),
      guardFailures: failures,
    },
    sources: intake(r),
    evidence: {
      b2Verdict: r.validation.verdict,
      b5OutputDigest: o.outputDigest,
      sourceDigest: o.sourceDigest,
      specSha256: o.bindings.specSha256,
      snapshotSha256: o.bindings.snapshotSha256,
      registerSha256: o.bindings.registerSha256,
      validationReportSha256: o.bindings.validationReportSha256,
      runtimeResultSha256: o.bindings.runtimeResultSha256,
      b4RecordSha256: r.record.recordSha256,
      ledgerAssetSha256: ledger(r),
      baseline: { sourceDigest: baseline.output.sourceDigest, snapshotSha256: baseline.output.bindings.snapshotSha256, ledgerAssetSha256: ledger(baseline) },
      change: r.def.sourceChange !== undefined ? { kind: "SOURCE_FIELD", sourceId: r.def.sourceChange.sourceId, field: r.def.sourceChange.field }
        : r.def.rightsChange !== undefined ? { kind: "RIGHTS", sourceId: r.def.rightsChange.sourceId, history: [...r.def.rightsChange.history] } : null,
    },
  };
  return { ...body, responseDigest: canonicalSha256(body) };
}
