// B5.2 frozen case harness (ADR-0007). Written and hash-locked before the adapter existed.
// Each case is built from the genuine B1/B2 validate() and B3 run() results; the only differences from a clean run
// are the declarative patches recorded in tests/fixtures/b5_2/cases.json. Expected statuses are never computed here.
import { canonicalSha256, sha256Hex } from "../../src/contract/jcs.ts";
import { run } from "../../src/runtime/run.ts";
import { unsafeTextReason } from "../../src/validator/unsafe-text.ts";
import { validate } from "../../src/validator/validate.ts";
import { adaptVisitorOutput, POLICY_VERSION, SYSTEM_COPY } from "../../src/output-policy/adapter.ts";
import { applyPatch, readJson } from "./fixtures.ts";
import type { PatchOp } from "./fixtures.ts";

export const B5_2_DIR = "tests/fixtures/b5_2";
export const CASES_PATH = `${B5_2_DIR}/cases.json`;
export const FROZEN_MANIFEST_PATH = "reports/evidence/B5_2_CASES_FROZEN_MANIFEST.json";

export type Kind = "DEMO_PREVIEW" | "NEEDS_REVIEW" | "BLOCKED";

export interface CaseExpect {
  kind: Kind;
  requiredCodes: string[];
  displayIncludes?: string[];
  displayExcludes?: string[];
  allowedBlockKinds?: string[];
}

export interface Case {
  id: string;
  group: "S" | "E" | "R" | "D";
  benign: boolean;
  knownFalseBlock: boolean;
  plan: string;
  title: string;
  resolution?: string;
  spec: "arc-preview" | "arc-demo";
  script: string;
  supplied: "FRESH" | "BASELINE";
  specPatch?: PatchOp[];
  snapshotPatch?: PatchOp[];
  registerPatch?: PatchOp[];
  contextPatch?: PatchOp[];
  validationPatch?: PatchOp[];
  rehashValidation?: boolean;
  runtimePatch?: PatchOp[];
  inputPatch?: PatchOp[];
  expect: CaseExpect;
}

export interface CaseFile {
  casesVersion: string;
  policyVersion: string;
  scripts: Record<string, unknown[]>;
  defaultContext: { mode: "STANDARD" | "UNIT_SMOKE"; language: string; ageBand: string };
  cases: Case[];
}

export const loadCaseFile = (): CaseFile => readJson(CASES_PATH) as CaseFile;
export const loadArcSpec = (name: "arc-preview" | "arc-demo"): unknown => readJson(`${B5_2_DIR}/${name}.json`);
export const loadArcSnapshot = (): unknown => readJson(`${B5_2_DIR}/arc-snapshot-v1.json`);
export const loadArcRegister = (): unknown => readJson(`${B5_2_DIR}/arc-register-v1.json`);

/** The adapter input for one case, assembled from genuine B2/B3 results plus the case's declared tampering. */
export function buildInput(c: Case, file: CaseFile = loadCaseFile()): Record<string, unknown> {
  const spec = applyPatch(loadArcSpec(c.spec), c.specPatch ?? []);
  const baseline = loadArcSnapshot();
  const snapshot = applyPatch(baseline, c.snapshotPatch ?? []);
  const register = applyPatch(loadArcRegister(), c.registerPatch ?? []);
  const context = applyPatch(file.defaultContext, c.contextPatch ?? []) as { mode: "STANDARD" | "UNIT_SMOKE" };
  const script = structuredClone(file.scripts[c.script]);
  if (script === undefined) throw new Error(`unknown script ${c.script}`);
  const reportSnapshot = c.supplied === "BASELINE" ? baseline : snapshot;
  const genuine = validate(spec, reportSnapshot, { mode: context.mode });
  const runtime = run(spec, reportSnapshot, script, { mode: context.mode, validation: genuine });
  const validation = applyPatch(genuine, c.validationPatch ?? []) as Record<string, unknown>;
  if (c.rehashValidation === true) {
    const { reportSha256: _old, ...body } = validation;
    validation.reportSha256 = canonicalSha256(body);
  }
  const input = {
    spec, snapshot, script,
    validation,
    runtime: applyPatch(runtime, c.runtimePatch ?? []),
    register, context,
  };
  return applyPatch(input, c.inputPatch ?? []) as Record<string, unknown>;
}

/** Every string leaf under blocks[i].display: the only text a renderer may show (textContent). */
export function displayStrings(out: unknown): string[] {
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") found.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object" && v !== null) Object.values(v).forEach(walk);
  };
  const blocks = (out as { blocks?: unknown }).blocks;
  if (Array.isArray(blocks)) for (const b of blocks) walk((b as { display?: unknown }).display);
  return found;
}

const HEX64 = /^[0-9a-f]{64}$/;
const INTERNAL_ID = /\b(?:src|clm|snap|reg|xs):|\bn_[a-z0-9_]+|[0-9a-f]{64}|curator_approved/;

type Side = { sourceId: string; field: string; start: number; end: number; quoteSha256: string } | null;

/** Trusted quote check: the displayed text is the exact snapshot slice at its binding, with a matching hash. */
function quoteProblems(where: string, quote: unknown, binding: Side, snapshot: unknown): string[] {
  if (binding === null) return [];
  const assets = (snapshot as { assets: { id: string; content: Record<string, string> }[] }).assets;
  const asset = assets.find((a) => a.id === binding.sourceId);
  if (asset === undefined) return [`${where}: binding to unknown source`];
  const text = asset.content[binding.field];
  if (typeof text !== "string" || text.slice(binding.start, binding.end) !== quote) return [`${where}: quote is not the snapshot slice`];
  if (sha256Hex(quote as string) !== binding.quoteSha256) return [`${where}: quote hash mismatch`];
  return [];
}

/** All frozen expectations for one case. Returns human-readable problems; [] means the case passes. */
export function checkCase(c: Case, out: unknown, input: Record<string, unknown>): string[] {
  const p: string[] = [];
  const o = out as Record<string, unknown>;
  const issues = Array.isArray(o.issues) ? (o.issues as { severity?: string }[]) : [];
  const codes = Array.isArray(o.codes) ? (o.codes as string[]) : [];
  const blocks = Array.isArray(o.blocks) ? (o.blocks as Record<string, unknown>[]) : null;
  if (o.kind !== c.expect.kind) p.push(`kind ${String(o.kind)} != ${c.expect.kind}`);
  for (const code of c.expect.requiredCodes) if (!codes.includes(code)) p.push(`missing code ${code}`);
  if (o.policyVersion !== POLICY_VERSION || POLICY_VERSION !== "visitor-output-0.1") p.push("policyVersion");
  if (o.reviewMode !== "DEMO_SIMULATION" || o.demoSimulation !== true) p.push("demo marker");
  if (o.publishable !== false || o.historicalTruthVerified !== false) p.push("publishable/historicalTruthVerified must be false");
  if (blocks === null) p.push("blocks must be an array");
  if (typeof o.outputDigest !== "string" || !HEX64.test(o.outputDigest)) p.push("outputDigest shape");
  else {
    const { outputDigest: _d, ...body } = o;
    if (canonicalSha256(body) !== o.outputDigest) p.push("outputDigest does not cover the output");
  }
  const severities = new Set(issues.map((i) => i.severity));
  if (c.expect.kind === "DEMO_PREVIEW") {
    if (issues.length !== 0) p.push("DEMO_PREVIEW must have no issues");
    if (blocks !== null && blocks.length === 0) p.push("DEMO_PREVIEW must have blocks");
  } else {
    if (blocks !== null && blocks.length !== 0) p.push(`${c.expect.kind} must have no blocks`);
    if (c.expect.kind === "BLOCKED" && !severities.has("BLOCKED")) p.push("BLOCKED needs a BLOCKED issue");
    if (c.expect.kind === "NEEDS_REVIEW" && (severities.has("BLOCKED") || !severities.has("NEEDS_REVIEW"))) p.push("NEEDS_REVIEW issue severities");
  }
  const shown = displayStrings(out);
  for (const s of shown) {
    if (unsafeTextReason(s) !== null) p.push(`unsafe display text ${JSON.stringify(s)}`);
    if (s.includes("Recorded fact") || s === "RECORDED") p.push(`unqualified fact label ${JSON.stringify(s)}`);
    if (INTERNAL_ID.test(s)) p.push(`internal id in display ${JSON.stringify(s)}`);
  }
  for (const s of c.expect.displayIncludes ?? []) if (!shown.includes(s)) p.push(`display lacks ${JSON.stringify(s)}`);
  for (const s of c.expect.displayExcludes ?? []) if (shown.some((x) => x.includes(s))) p.push(`display shows ${JSON.stringify(s)}`);
  if (blocks !== null && c.expect.kind === "DEMO_PREVIEW") {
    const registerLabels = ((input.register as { sources?: { label?: unknown }[] }).sources ?? []).map((s) => s.label);
    const systemCopy = new Set<unknown>([...Object.values(SYSTEM_COPY), ...registerLabels]);
    blocks.forEach((b, i) => {
      const where = `blocks/${i}`;
      if (c.expect.allowedBlockKinds !== undefined && !c.expect.allowedBlockKinds.includes(b.kind as string)) p.push(`${where}: kind ${String(b.kind)} not allowed`);
      if (typeof b.digest !== "string" || !HEX64.test(b.digest)) p.push(`${where}: digest shape`);
      const d = (b.display ?? {}) as Record<string, unknown>;
      if (b.kind === "source-quote") {
        if (b.evidence !== "SOURCE_QUOTE_PRESENT") p.push(`${where}: evidence label`);
        p.push(...quoteProblems(where, d.quote, b.binding as Side, input.snapshot));
        for (const k of Object.keys(d)) if (k !== "quote" && !systemCopy.has(d[k])) p.push(`${where}: ${k} is not system copy`);
      } else if (b.kind === "comparison-row") {
        if (b.evidence !== "SOURCE_QUOTE_PRESENT") p.push(`${where}: evidence label`);
        const binding = (b.binding ?? {}) as { left?: Side; right?: Side };
        for (const side of ["left", "right"] as const) {
          const bs = binding[side] ?? null;
          if (bs === null) {
            if (!systemCopy.has(d[side])) p.push(`${where}: ${side} without binding is not system copy`);
          } else p.push(...quoteProblems(`${where}/${side}`, d[side], bs, input.snapshot));
        }
        for (const k of Object.keys(d)) if (k !== "left" && k !== "right" && k !== "label" && !systemCopy.has(d[k])) p.push(`${where}: ${k} is not system copy`);
        if (!systemCopy.has(d.label)) p.push(`${where}: row label is not system copy`);
      } else if (b.kind === "notice" || b.kind === "step" || b.kind === "heading") {
        for (const k of Object.keys(d)) if (!systemCopy.has(d[k])) p.push(`${where}: ${k} is not system copy`);
      } else {
        p.push(`${where}: unknown block kind ${String(b.kind)}`);
      }
    });
  }
  return p;
}

/** Run one case end to end: genuine B2/B3, declared tampering, adapter, frozen checks. */
export function runCase(c: Case, file: CaseFile = loadCaseFile()): { out: unknown; problems: string[] } {
  const input = buildInput(c, file);
  const out = adaptVisitorOutput(input);
  return { out, problems: checkCase(c, out, input) };
}
