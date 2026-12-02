// Test helpers: load frozen B0 fixtures and apply the oracle's RFC 6902 subset patches (add, replace, remove).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function readJson(rel: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
}

export interface PatchOp {
  op: "add" | "replace" | "remove";
  path: string;
  value?: unknown;
}

export interface ValidatorCase {
  id: string;
  title: string;
  base: "two-object" | "one-object";
  mode: "STANDARD" | "UNIT_SMOKE";
  specPatch: PatchOp[];
  snapshotPatch: PatchOp[];
  expect: { verdict: string; codes: string[]; publishable: boolean; publishBlockers: string[] };
}

export function loadBase(base: "two-object" | "one-object"): unknown {
  return readJson(`tests/fixtures/specs/${base}.json`);
}

export function loadSnapshot(): unknown {
  return readJson("tests/fixtures/snapshots/synthetic-v1.json");
}

export function loadValidatorCases(): ValidatorCase[] {
  return (readJson("tests/fixtures/oracle/validator-cases.json") as { cases: ValidatorCase[] }).cases;
}

const unescape = (seg: string): string => seg.replaceAll("~1", "/").replaceAll("~0", "~");

/** Returns a patched deep copy; never mutates the input. */
export function applyPatch(doc: unknown, ops: PatchOp[]): unknown {
  const out = structuredClone(doc);
  for (const op of ops) {
    const segs = op.path.split("/").slice(1).map(unescape);
    const last = segs.pop();
    if (last === undefined) throw new Error(`empty patch path ${op.path}`);
    let parent: unknown = out;
    for (const s of segs) {
      parent = Array.isArray(parent) ? parent[Number(s)] : (parent as Record<string, unknown>)[s];
      if (parent === undefined) throw new Error(`patch path not found: ${op.path}`);
    }
    if (Array.isArray(parent)) {
      const idx = last === "-" ? parent.length : Number(last);
      if (op.op === "add") parent.splice(idx, 0, structuredClone(op.value));
      else if (op.op === "replace") parent[idx] = structuredClone(op.value);
      else parent.splice(idx, 1);
    } else {
      const obj = parent as Record<string, unknown>;
      if (op.op === "remove") delete obj[last];
      else obj[last] = structuredClone(op.value);
    }
  }
  return out;
}

export function deepFreeze<T>(v: T): T {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}
