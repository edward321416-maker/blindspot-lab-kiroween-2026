// Shared harness for the frozen runtime cases R01–R06 (used by tests and tools/b3-evidence.ts). No test() calls here.
import { run } from "../../src/runtime/run.ts";
import type { RuntimeResult, Step } from "../../src/runtime/run.ts";
import { validate } from "../../src/validator/validate.ts";
import { applyPatch, loadBase, loadSnapshot, loadValidatorCases, readJson } from "./fixtures.ts";

export interface RuntimeCase {
  id: string;
  title: string;
  base: "two-object" | "one-object";
  mode: "STANDARD" | "UNIT_SMOKE";
  script: unknown[];
  validationFrom?: string;
  expect: Record<string, unknown>;
}

export function loadRuntimeCases(): RuntimeCase[] {
  return (readJson("tests/fixtures/oracle/runtime-cases.json") as { cases: RuntimeCase[] }).cases;
}

/** Trusted-harness execution of one frozen case: validate exactly as the harness would, then run. */
export function executeCase(c: RuntimeCase): RuntimeResult {
  const spec = loadBase(c.base);
  const snapshot = loadSnapshot();
  let validation: unknown;
  if (c.validationFrom !== undefined) {
    const v = loadValidatorCases().find((x) => x.id === c.validationFrom);
    if (v === undefined) throw new Error(`unknown validationFrom ${c.validationFrom}`);
    validation = validate(applyPatch(loadBase(v.base), v.specPatch), applyPatch(loadSnapshot(), v.snapshotPatch), { mode: v.mode });
  } else {
    validation = validate(spec, snapshot, { mode: c.mode });
  }
  return run(spec, snapshot, c.script, { mode: c.mode, validation });
}

const stepFor = (r: RuntimeResult, node: string): Step | undefined => r.steps.find((s) => s.node === node && s.output !== null);

/** Compare a result with the frozen expectation; returns mismatches (empty when it matches). */
export function compareCase(c: RuntimeCase, r: RuntimeResult): string[] {
  const e = c.expect;
  const out: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown): void => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) out.push(`${name}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
  };
  check("error", r.error, e.error ?? null);
  if (e.stateTrace !== undefined) check("stateTrace", r.stateTrace, e.stateTrace);
  if (e.terminalReached !== undefined) check("terminalReached", r.terminalReached, e.terminalReached);
  if (e.encoder !== undefined) {
    const enc = e.encoder as { node: string; input: string; code: string };
    const o = stepFor(r, enc.node)?.output;
    check("encoder", o === undefined ? null : { node: o.nodeId, input: o.input, code: o.code }, enc);
  }
  if (e.compareStatuses !== undefined) {
    const rows = stepFor(r, "n_cmp")?.output?.rows as { left: { status: string }; right: { status: string } }[] | undefined;
    check("compareStatuses", rows?.map((x) => [x.left.status, x.right.status]) ?? null, e.compareStatuses);
  }
  if (e.infoLabels !== undefined) {
    const items = stepFor(r, "n_info")?.output?.items as { label: string }[] | undefined;
    check("infoLabels", items?.map((x) => x.label) ?? null, e.infoLabels);
  }
  if (e.errorAtStep !== undefined) {
    const at = e.errorAtStep as { index: number; error: string };
    const s = r.steps[at.index];
    check("errorAtStep", s === undefined ? null : { index: s.index, error: s.error }, at);
    check("errorStepHasNoOutputOrEvent", s === undefined ? null : [s.output, s.event, s.fromState === s.toState], [null, null, true]);
  }
  return out;
}
