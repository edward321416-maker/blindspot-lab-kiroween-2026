// D2-V0 scenario runner (ADR-0008). Pure: the trusted fixture texts are passed in by the loopback server, which owns
// all I/O. Every call re-runs the genuine chain on the scenario's source and rights state:
// validateText (B1+B2) -> run (B3) -> integrate (B4 record) -> adaptVisitorOutput (B5.2). No decision is hand-made here.
import { canonicalSha256, isPlainObject } from "../contract/jcs.ts";
import { parseJsonText } from "../contract/spec.ts";
import { integrate } from "../integration/pipeline.ts";
import type { IntegrationRecord } from "../integration/pipeline.ts";
import { adaptVisitorOutput } from "../output-policy/adapter.ts";
import type { VisitorOutput } from "../output-policy/adapter.ts";
import { run } from "../runtime/run.ts";
import type { RuntimeResult } from "../runtime/run.ts";
import { validateText } from "../validator/validate.ts";
import type { ValidationResult } from "../validator/validate.ts";

export const SCENARIO_IDS = ["BASELINE_QUOTE", "WITH_UNREVIEWED_QUESTIONS", "DIRECT_FIELD_CHANGE", "UNREFERENCED_FIELD_CHANGE",
  "REVOKE_RIGHTS", "RESTORE_RIGHTS"] as const;
export type ScenarioId = typeof SCENARIO_IDS[number];

export interface ScenarioDef {
  id: ScenarioId;
  spec: string;
  script: string;
  sourceChange?: { sourceId: string; field: string; from: string; to: string; assetSha256After: string };
  rightsChange?: { sourceId: string; history: string[] };
}
export interface Catalog {
  catalogVersion: string;
  sourceRevision: string;
  context: { mode: "STANDARD"; language: string; ageBand: string };
  scripts: Record<string, unknown[]>;
  scenarios: ScenarioDef[];
}
/** Trusted inputs, already read and hash-checked by the server. */
export interface Trusted { catalog: Catalog; specTexts: Record<string, string>; snapshot: unknown; register: unknown }

export interface ScenarioRun {
  scenarioId: ScenarioId;
  def: ScenarioDef;
  snapshot: { assets: { id: string; sha256: string; content: Record<string, string> }[] };
  register: { sources: { sourceId: string; label: string; status: string[]; textFields: Record<string, string> }[] };
  spec: unknown;
  validation: ValidationResult;
  runtime: RuntimeResult;
  record: IntegrationRecord;
  output: VisitorOutput;
  /** Problems with the chain itself (scenario data or cross-stage hashes). Any entry makes the response BLOCKED. */
  chainProblems: string[];
}

export const isScenarioId = (v: unknown): v is ScenarioId => typeof v === "string" && (SCENARIO_IDS as readonly string[]).includes(v);

/** Structural problems of the catalog: exactly the six known scenarios, each declaring only known changes. */
export function catalogProblems(c: unknown): string[] {
  const p: string[] = [];
  if (!isPlainObject(c) || !Array.isArray(c.scenarios) || !isPlainObject(c.scripts) || !isPlainObject(c.context)) return ["CATALOG_SHAPE"];
  const ids = c.scenarios.map((s) => (isPlainObject(s) ? s.id : null));
  if (JSON.stringify(ids) !== JSON.stringify(SCENARIO_IDS)) p.push("CATALOG_SCENARIO_IDS");
  if (c.context.mode !== "STANDARD") p.push("CATALOG_MODE");
  for (const s of c.scenarios) {
    if (!isPlainObject(s)) continue;
    for (const k of Object.keys(s)) if (!["id", "spec", "script", "sourceChange", "rightsChange"].includes(k)) p.push(`CATALOG_FIELD_${k}`);
    if (typeof s.script !== "string" || !Object.hasOwn(c.scripts, s.script)) p.push("CATALOG_SCRIPT");
  }
  return p;
}

/** Build one scenario's trusted state and run the genuine B1 -> B5.2 chain on it. */
export function runScenario(t: Trusted, id: ScenarioId): ScenarioRun {
  const def = t.catalog.scenarios.find((s) => s.id === id) as ScenarioDef;
  const chainProblems: string[] = [];
  const snapshot = structuredClone(t.snapshot) as ScenarioRun["snapshot"];
  const register = structuredClone(t.register) as ScenarioRun["register"];
  if (def.sourceChange !== undefined) {
    const ch = def.sourceChange;
    const asset = snapshot.assets.find((a) => a.id === ch.sourceId);
    if (asset === undefined || asset.content[ch.field] !== ch.from) chainProblems.push("SOURCE_CHANGE_PRECONDITION");
    else {
      asset.content[ch.field] = ch.to;
      // The trusted snapshot generator recomputes the content hash; the declared value must agree.
      asset.sha256 = canonicalSha256(asset.content);
      if (asset.sha256 !== ch.assetSha256After) chainProblems.push("SOURCE_CHANGE_HASH");
    }
  }
  if (def.rightsChange !== undefined) {
    const entry = register.sources.find((s) => s.sourceId === def.rightsChange?.sourceId);
    if (entry === undefined) chainProblems.push("RIGHTS_CHANGE_TARGET");
    else entry.status = [...def.rightsChange.history];
  }
  const specText = t.specTexts[def.spec];
  const script = structuredClone(t.catalog.scripts[def.script]);
  const mode = t.catalog.context.mode;
  const validation = validateText(specText, snapshot, { mode });
  const parsed = parseJsonText(specText);
  const spec = parsed.issues.length === 0 ? parsed.value : undefined;
  const runtime = run(spec, snapshot, script, { mode, validation });
  const record = integrate(def.id, specText, snapshot, script, { mode });
  const output = adaptVisitorOutput({ spec, snapshot, script, validation, runtime, register, context: t.catalog.context });
  if (record.validation.reportSha256 !== validation.reportSha256) chainProblems.push("B4_B2_REPORT_MISMATCH");
  if (record.runtime.resultSha256 !== runtime.resultSha256) chainProblems.push("B4_B3_RESULT_MISMATCH");
  if (output.bindings.validationReportSha256 !== validation.reportSha256) chainProblems.push("B5_B2_REPORT_MISMATCH");
  if (output.bindings.runtimeResultSha256 !== runtime.resultSha256) chainProblems.push("B5_B3_RESULT_MISMATCH");
  return { scenarioId: id, def, snapshot, register, spec, validation, runtime, record, output, chainProblems };
}
