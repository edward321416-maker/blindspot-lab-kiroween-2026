// ExperienceSpec v0.2 and SourceSnapshot structural contract (B1). requirements.md R2, design.md §1–3, §8.
// B1 checks structure, types, bounds, versions, privileged and unknown fields. Semantic evidence, references,
// rights, UNSAFE_TEXT and graph reachability are B2 and are deliberately absent here.
import { canonicalize, isPlainObject, JCS_MAX_DEPTH, JcsError, pointer, sha256Hex } from "./jcs.ts";

export type Mode = "STANDARD" | "UNIT_SMOKE";

export type ContractCode =
  | "BOUND_EXCEEDED"
  | "DUPLICATE_KEY"
  | "FORGED_STATUS"
  | "INVALID_JSON"
  | "INVALID_STRING"
  | "NON_INTEGER_NUMBER"
  | "OBJECT_COUNT_OUT_OF_RANGE"
  | "PRIMITIVE_NOT_ALLOWED"
  | "PRIVILEGED_FIELD"
  | "SCHEMA_INVALID"
  | "UNKNOWN_FIELD"
  | "UNSUPPORTED_SCHEMA_VERSION";

/** Every code the B1 contract layer can emit. Other frozen oracle codes belong to B2. */
export const CONTRACT_CODES: readonly ContractCode[] = [
  "BOUND_EXCEEDED", "DUPLICATE_KEY", "FORGED_STATUS", "INVALID_JSON", "INVALID_STRING", "NON_INTEGER_NUMBER",
  "OBJECT_COUNT_OUT_OF_RANGE", "PRIMITIVE_NOT_ALLOWED", "PRIVILEGED_FIELD", "SCHEMA_INVALID", "UNKNOWN_FIELD",
  "UNSUPPORTED_SCHEMA_VERSION",
];

export interface Issue {
  code: ContractCode;
  path: string;
}

export interface ContractResult {
  ok: boolean;
  codes: ContractCode[];
  issues: Issue[];
}

export interface SpecContractResult extends ContractResult {
  mode: Mode;
  /** SHA-256 of the canonical spec, or null when the input is outside the canonical subset. */
  specSha256: string | null;
  canonicalBytes: number | null;
}

export const SCHEMA_VERSION = "0.2";
export const PRIMITIVES = ["info-panel@1", "compare-cards@1", "sequence-encoder@1", "research-task@1"] as const;
export const LIMITS = { specCanonicalBytes: 65_536, specTextBytes: 262_144, depth: JCS_MAX_DEPTH } as const;

/**
 * Names reserved for system-owned records. They are rejected anywhere in an AI-authored spec,
 * including inside otherwise unknown subtrees (ADR-0002).
 */
export const PRIVILEGED_NAMES: ReadonlySet<string> = new Set([
  "verification", "curatorApproval", "approval", "publication", "publishStatus", "publishable", "publishBlockers",
  "specSha256", "snapshotSha256", "buildSha256", "resultSha256",
]);

const RE = {
  spec: /^xs:[a-z0-9][a-z0-9._-]{2,63}$/,
  snapshot: /^snap:[a-z0-9][a-z0-9._-]{2,63}$/,
  source: /^src:[a-z0-9][a-z0-9._-]{2,63}$/,
  claim: /^clm:[a-z0-9][a-z0-9._-]{2,63}$/,
  node: /^n_[a-z0-9_]{1,31}$/,
  state: /^[a-z][a-z0-9_]{0,31}$/,
  field: /^[a-z][a-zA-Z0-9]{0,31}$/,
  sha256: /^[0-9a-f]{64}$/,
  port: /^n_[a-z0-9_]{1,31}\.[a-z][a-zA-Z0-9]{0,31}$/,
  event: /^(?:user:start|n_[a-z0-9_]{1,31}\.[a-z][a-zA-Z0-9]{0,31})$/,
  urn: /^urn:recollection:synthetic:[a-z0-9][a-z0-9._-]{0,63}$/,
  utc: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
} as const;

type Schema =
  | { t: "str"; min: number; max: number; re?: RegExp; oneOf?: readonly string[]; oneOfCode?: ContractCode; noReserved?: boolean }
  | { t: "int"; min: number; max: number }
  | { t: "arr"; of: Schema; min: number; max: number; unique?: boolean; uniqueBy?: string; countCode?: ContractCode }
  | { t: "obj"; req: Record<string, Schema>; opt: Record<string, Schema> }
  | { t: "nullable"; of: Schema }
  | { t: "status" }
  | { t: "node" }
  | { t: "content" };

const str = (min: number, max: number, re?: RegExp): Schema => ({ t: "str", min, max, re });
const id = (re: RegExp): Schema => ({ t: "str", min: 1, max: 80, re });
const oneOf = (values: readonly string[], oneOfCode?: ContractCode): Schema => ({ t: "str", min: 1, max: 80, oneOf: values, oneOfCode });
const int = (min: number, max: number): Schema => ({ t: "int", min, max });
const arr = (of: Schema, min: number, max: number, extra: { unique?: boolean; uniqueBy?: string; countCode?: ContractCode } = {}): Schema =>
  ({ t: "arr", of, min, max, ...extra });
const obj = (req: Record<string, Schema>, opt: Record<string, Schema> = {}): Schema => ({ t: "obj", req, opt });

const SRC_ID = id(RE.source);
const CLAIM_ID = id(RE.claim);
const STATE = id(RE.state);
/** Record field names: also refuses names that collide with Object.prototype members ("constructor", "toString"...). */
const FIELD_NAME: Schema = { t: "str", min: 1, max: 32, re: RE.field, noReserved: true };

export function isReservedName(name: string): boolean {
  return name in Object.prototype || name === "prototype";
}

const CLAIM = obj(
  { id: CLAIM_ID, statement: str(1, 400), claimKind: oneOf(["HISTORICAL_FACT", "EDUCATIONAL_MODEL", "INFERENCE", "UNKNOWN"]), status: { t: "status" } },
  {
    sourceId: SRC_ID,
    locator: obj({ field: FIELD_NAME, start: int(0, 999), end: int(1, 1000), quoteSha256: id(RE.sha256) }),
    derivedFrom: arr(CLAIM_ID, 1, 8, { unique: true }),
  },
);

const PARAMS: Record<string, Schema> = {
  "info-panel@1": obj({ heading: str(1, 80), claimIds: arr(CLAIM_ID, 1, 8, { unique: true }) }),
  "compare-cards@1": obj({
    leftSourceId: SRC_ID,
    rightSourceId: SRC_ID,
    rows: arr(obj({ label: str(1, 40), leftClaimId: { t: "nullable", of: CLAIM_ID }, rightClaimId: { t: "nullable", of: CLAIM_ID } }), 1, 6),
  }),
  "sequence-encoder@1": obj({ tableId: oneOf(["syn-signal-1@1"]), tableSourceId: SRC_ID, modelClaimId: CLAIM_ID, maxInputLen: int(1, 32) }),
  "research-task@1": obj({
    questions: arr(obj({ text: str(1, 160), unknownClaimId: CLAIM_ID }), 1, 6),
    suggestedEvidence: arr(str(1, 160), 0, 6),
  }),
};

function specSchema(mode: Mode): Schema {
  const objects = mode === "UNIT_SMOKE"
    ? arr(SRC_ID, 1, 1, { unique: true, countCode: "OBJECT_COUNT_OUT_OF_RANGE" })
    : arr(SRC_ID, 2, 4, { unique: true, countCode: "OBJECT_COUNT_OUT_OF_RANGE" });
  return obj({
    schemaVersion: oneOf([SCHEMA_VERSION]),
    specId: id(RE.spec),
    claims: arr(CLAIM, 1, 40, { uniqueBy: "id" }),
    plan: obj({
      audience: obj({ ageBand: oneOf(["AGES_8_11", "AGES_12_15", "AGES_16_18", "ADULT_GENERAL"]), language: oneOf(["en", "ko"]) }),
      learningObjective: obj({ statement: str(1, 300), level: oneOf(["REMEMBER", "UNDERSTAND", "APPLY", "ANALYZE"]) }),
      objects,
      allowedPrimitives: arr(oneOf(PRIMITIVES, "PRIMITIVE_NOT_ALLOWED"), 1, 4, { unique: true }),
      refusals: arr(obj({
        requestedCapability: str(1, 200),
        reasonCode: oneOf(["MISSING_EVIDENCE", "RIGHTS_NOT_CLEARED", "PRIMITIVE_NOT_ALLOWED", "OUT_OF_SCOPE"]),
        missingClaimIds: arr(CLAIM_ID, 0, 8, { unique: true }),
        safeAlternative: str(1, 200),
      }), 0, 6),
    }),
    graph: obj({
      nodes: arr({ t: "node" }, 1, 12),
      edges: arr(obj({ from: id(RE.port), to: id(RE.port) }), 0, 12),
      stateMachine: obj({
        states: arr(STATE, 2, 16),
        initial: STATE,
        terminal: arr(STATE, 1, 4),
        transitions: arr(obj({ from: STATE, event: id(RE.event), to: STATE }), 1, 32),
      }),
    }),
  });
}

const SNAPSHOT_SCHEMA: Schema = obj({
  snapshotVersion: oneOf([SCHEMA_VERSION]),
  snapshotId: id(RE.snapshot),
  assets: arr(obj({
    id: SRC_ID,
    provider: oneOf(["SYNTHETIC_FIXTURE"]),
    canonicalUrl: str(1, 300, RE.urn),
    rightsUri: str(1, 300),
    license: oneOf(["CC0-1.0", "PDM-1.0", "NoC-US", "RESTRICTED", "UNKNOWN"]),
    mediaType: oneOf(["application/json"]),
    retrievedAt: str(20, 20, RE.utc),
    attribution: str(1, 300),
    content: { t: "content" },
    sha256: id(RE.sha256),
  }), 1, 16, { uniqueBy: "id" }),
});

/**
 * Pass 1: number and string subset, privileged names, depth. Never descends past LIMITS.depth.
 * `exempt(parentPath)` lets system-owned record content use ordinary names such as "publication" (ADR-0003).
 */
function globalPass(v: unknown, path: string, depth: number, issues: Issue[], exempt?: (parentPath: string) => boolean): void {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) issues.push({ code: "NON_INTEGER_NUMBER", path });
    return;
  }
  if (typeof v === "string") {
    if (!v.isWellFormed()) issues.push({ code: "INVALID_STRING", path });
    return;
  }
  if (v === null || typeof v === "boolean") return;
  if (typeof v !== "object") {
    issues.push({ code: "SCHEMA_INVALID", path });
    return;
  }
  if (depth >= LIMITS.depth) {
    issues.push({ code: "BOUND_EXCEEDED", path });
    return;
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) globalPass(v[i], pointer(path, i), depth + 1, issues, exempt);
    return;
  }
  if (!isPlainObject(v)) {
    issues.push({ code: "SCHEMA_INVALID", path });
    return;
  }
  for (const k of Object.keys(v)) {
    const p = pointer(path, k);
    if (!k.isWellFormed()) {
      issues.push({ code: "INVALID_STRING", path: p });
      continue;
    }
    if (PRIVILEGED_NAMES.has(k) && exempt?.(path) !== true) {
      issues.push({ code: "PRIVILEGED_FIELD", path: p });
      continue;
    }
    globalPass(v[k], p, depth + 1, issues, exempt);
  }
}

/** Pass 2: closed-schema walk. Uses Object.hasOwn so inherited names such as "constructor" never count as fields. */
function walk(v: unknown, s: Schema, path: string, issues: Issue[]): void {
  switch (s.t) {
    case "str": {
      if (typeof v !== "string") {
        issues.push({ code: "SCHEMA_INVALID", path });
        return;
      }
      if (v.length < s.min || v.length > s.max) issues.push({ code: "BOUND_EXCEEDED", path });
      else if (s.oneOf !== undefined && !s.oneOf.includes(v)) issues.push({ code: s.oneOfCode ?? "SCHEMA_INVALID", path });
      else if (s.re !== undefined && !s.re.test(v)) issues.push({ code: "SCHEMA_INVALID", path });
      else if (s.noReserved === true && isReservedName(v)) issues.push({ code: "SCHEMA_INVALID", path });
      return;
    }
    case "int": {
      if (typeof v !== "number") {
        issues.push({ code: "SCHEMA_INVALID", path });
        return;
      }
      if (!Number.isSafeInteger(v)) return; // reported once by globalPass, never also bound-checked (design.md §3)
      if (v < s.min || v > s.max) issues.push({ code: "BOUND_EXCEEDED", path });
      return;
    }
    case "nullable":
      if (v !== null) walk(v, s.of, path, issues);
      return;
    case "status":
      if (typeof v !== "string") issues.push({ code: "SCHEMA_INVALID", path });
      else if (v !== "PROPOSED") issues.push({ code: "FORGED_STATUS", path });
      return;
    case "arr": {
      if (!Array.isArray(v)) {
        issues.push({ code: "SCHEMA_INVALID", path });
        return;
      }
      if (v.length < s.min || v.length > s.max) issues.push({ code: s.countCode ?? "BOUND_EXCEEDED", path });
      const n = Math.min(v.length, s.max);
      const seen = new Set<string>();
      for (let i = 0; i < n; i++) {
        const item = v[i];
        walk(item, s.of, pointer(path, i), issues);
        let key: unknown = undefined;
        if (s.unique === true) key = item;
        else if (s.uniqueBy !== undefined && isPlainObject(item) && Object.hasOwn(item, s.uniqueBy)) key = item[s.uniqueBy];
        if (typeof key === "string") {
          if (seen.has(key)) issues.push({ code: "SCHEMA_INVALID", path: pointer(path, i) });
          seen.add(key);
        }
      }
      return;
    }
    case "obj": {
      if (!isPlainObject(v)) {
        issues.push({ code: "SCHEMA_INVALID", path });
        return;
      }
      for (const k of Object.keys(v)) {
        if (Object.hasOwn(s.req, k) || Object.hasOwn(s.opt, k)) continue;
        if (!PRIVILEGED_NAMES.has(k)) issues.push({ code: "UNKNOWN_FIELD", path: pointer(path, k) });
      }
      for (const k of Object.keys(s.req)) {
        if (Object.hasOwn(v, k)) walk(v[k], s.req[k], pointer(path, k), issues);
        else issues.push({ code: "SCHEMA_INVALID", path: pointer(path, k) });
      }
      for (const k of Object.keys(s.opt)) {
        if (Object.hasOwn(v, k)) walk(v[k], s.opt[k], pointer(path, k), issues);
      }
      return;
    }
    case "node": {
      if (!isPlainObject(v)) {
        issues.push({ code: "SCHEMA_INVALID", path });
        return;
      }
      for (const k of Object.keys(v)) {
        if (k !== "id" && k !== "type" && k !== "params" && !PRIVILEGED_NAMES.has(k)) issues.push({ code: "UNKNOWN_FIELD", path: pointer(path, k) });
      }
      if (Object.hasOwn(v, "id")) walk(v.id, id(RE.node), pointer(path, "id"), issues);
      else issues.push({ code: "SCHEMA_INVALID", path: pointer(path, "id") });
      if (!Object.hasOwn(v, "params")) issues.push({ code: "SCHEMA_INVALID", path: pointer(path, "params") });
      const type = v.type;
      if (!Object.hasOwn(v, "type") || typeof type !== "string") {
        issues.push({ code: "SCHEMA_INVALID", path: pointer(path, "type") });
        return;
      }
      if (!(PRIMITIVES as readonly string[]).includes(type) || !Object.hasOwn(PARAMS, type)) {
        issues.push({ code: "PRIMITIVE_NOT_ALLOWED", path: pointer(path, "type") }); // parameters of unknown types are not validated
        return;
      }
      if (Object.hasOwn(v, "params")) walk(v.params, PARAMS[type], pointer(path, "params"), issues);
      return;
    }
    case "content": {
      if (!isPlainObject(v)) {
        issues.push({ code: "SCHEMA_INVALID", path });
        return;
      }
      const keys = Object.keys(v);
      if (keys.length < 1 || keys.length > 8) issues.push({ code: "BOUND_EXCEEDED", path });
      for (const k of keys) {
        const p = pointer(path, k);
        if (!RE.field.test(k) || isReservedName(k)) issues.push({ code: "SCHEMA_INVALID", path: p });
        else walk(v[k], str(1, 1000), p, issues);
      }
      return;
    }
  }
}

/** A node type is only allowed if the plan lists it (R4.1). Unknown types are already PRIMITIVE_NOT_ALLOWED. */
function crossCheckAllowedPrimitives(spec: Record<string, unknown>, issues: Issue[]): void {
  const plan = spec.plan;
  const graph = spec.graph;
  if (!isPlainObject(plan) || !isPlainObject(graph)) return;
  const allowed = plan.allowedPrimitives;
  const nodes = graph.nodes;
  if (!Array.isArray(allowed) || !Array.isArray(nodes)) return;
  for (let i = 0; i < Math.min(nodes.length, 12); i++) {
    const n = nodes[i];
    if (!isPlainObject(n) || typeof n.type !== "string") continue;
    if ((PRIMITIVES as readonly string[]).includes(n.type) && !allowed.includes(n.type)) {
      issues.push({ code: "PRIMITIVE_NOT_ALLOWED", path: pointer(pointer(pointer("/graph", "nodes"), i), "type") });
    }
  }
}

function finish(issues: Issue[]): { codes: ContractCode[]; issues: Issue[] } {
  const unique = new Map<string, Issue>();
  for (const i of issues) unique.set(`${i.path}\u0000${i.code}`, i);
  const sorted = [...unique.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const codes = [...new Set(sorted.map((i) => i.code))].sort();
  return { codes, issues: sorted };
}

/**
 * Validate an already parsed ExperienceSpec against the v0.2 structural contract.
 * `mode` comes only from the trusted caller; a `mode` field inside the spec is UNKNOWN_FIELD.
 * Never mutates its input.
 */
export function validateSpecContract(spec: unknown, options: { mode: Mode }): SpecContractResult {
  const mode = options.mode;
  if (mode !== "STANDARD" && mode !== "UNIT_SMOKE") throw new TypeError("mode must be STANDARD or UNIT_SMOKE");
  const base = { mode, specSha256: null, canonicalBytes: null };
  if (!isPlainObject(spec)) return { ok: false, ...base, codes: ["SCHEMA_INVALID"], issues: [{ code: "SCHEMA_INVALID", path: "" }] };
  if (!Object.hasOwn(spec, "schemaVersion") || spec.schemaVersion !== SCHEMA_VERSION) {
    // Fail closed without interpreting the rest of the document (design.md §5).
    return { ok: false, ...base, codes: ["UNSUPPORTED_SCHEMA_VERSION"], issues: [{ code: "UNSUPPORTED_SCHEMA_VERSION", path: "/schemaVersion" }] };
  }
  const issues: Issue[] = [];
  globalPass(spec, "", 0, issues);
  walk(spec, specSchema(mode), "", issues);
  crossCheckAllowedPrimitives(spec, issues);
  let specSha256: string | null = null;
  let canonicalBytes: number | null = null;
  try {
    const canonical = canonicalize(spec);
    canonicalBytes = Buffer.byteLength(canonical, "utf8");
    specSha256 = sha256Hex(canonical);
    if (canonicalBytes > LIMITS.specCanonicalBytes) issues.push({ code: "BOUND_EXCEEDED", path: "" });
  } catch (e) {
    if (!(e instanceof JcsError)) throw e;
    // Already reported by globalPass (non-integer, malformed string, depth or unsupported value).
  }
  const done = finish(issues);
  return { ok: done.codes.length === 0, mode, specSha256, canonicalBytes, ...done };
}

/** Structural contract for a system-owned SourceSnapshot. Content hashes are verified in B2, not here. */
export function validateSnapshotContract(snapshot: unknown): ContractResult {
  const issues: Issue[] = [];
  globalPass(snapshot, "", 0, issues, (parent) => /^\/assets\/\d+\/content$/.test(parent));
  walk(snapshot, SNAPSHOT_SCHEMA, "", issues);
  const done = finish(issues);
  return { ok: done.codes.length === 0, ...done };
}

/**
 * True if a JSON number literal denotes an integer exactly. JSON.parse rounds to the nearest double, so
 * "12.0000000000000001" would silently become 12; the text front end rejects such literals instead.
 */
export function isIntegralLiteral(intPart: string, frac: string | undefined, exp: string | undefined): boolean {
  const fracDigits = frac === undefined ? "" : frac.slice(1);
  const e = exp === undefined ? 0 : Number(exp);
  if (!Number.isSafeInteger(e)) return false;
  const shift = e - fracDigits.length;
  if (shift >= 0) return true;
  const digits = intPart.replace("-", "") + fracDigits;
  const k = -shift;
  return /^0*$/.test(k >= digits.length ? digits : digits.slice(digits.length - k));
}

const NUMBER_TOKEN = /(-?(?:0|[1-9]\d*))(\.\d+)?(?:[eE]([+-]?\d+))?/y;

/**
 * Strict text front end. JSON.parse silently keeps the last of duplicate keys, which lets two readers of the same
 * bytes see different documents; this scan rejects duplicates (after unescaping), excessive nesting and
 * non-integral number literals first. Paths are "@<offset>" because the scan does not build a full pointer.
 */
export function parseJsonText(text: string): { value: unknown; issues: Issue[] } {
  if (typeof text !== "string") return { value: undefined, issues: [{ code: "INVALID_JSON", path: "" }] };
  if (Buffer.byteLength(text, "utf8") > LIMITS.specTextBytes) return { value: undefined, issues: [{ code: "BOUND_EXCEEDED", path: "" }] };
  const issues: Issue[] = [];
  const stack: { obj: boolean; keys: Set<string>; expectKey: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "-" || (c >= "0" && c <= "9")) {
      NUMBER_TOKEN.lastIndex = i;
      const m = NUMBER_TOKEN.exec(text);
      if (m !== null) {
        if (!isIntegralLiteral(m[1], m[2], m[3])) issues.push({ code: "NON_INTEGER_NUMBER", path: `@${i}` });
        i += m[0].length - 1;
      }
    } else if (c === "{" || c === "[") {
      if (stack.length >= LIMITS.depth) return { value: undefined, issues: [{ code: "BOUND_EXCEEDED", path: `@${i}` }] };
      stack.push({ obj: c === "{", keys: new Set(), expectKey: c === "{" });
    } else if (c === "}" || c === "]") {
      stack.pop();
    } else if (c === "," || c === ":") {
      const top = stack.at(-1);
      if (top !== undefined && top.obj) top.expectKey = c === ",";
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      if (j >= text.length) break; // unterminated string: JSON.parse reports it below
      const top = stack.at(-1);
      if (top !== undefined && top.obj && top.expectKey) {
        let key: unknown;
        try {
          key = JSON.parse(text.slice(i, j + 1));
        } catch {
          break;
        }
        if (typeof key === "string") {
          if (top.keys.has(key)) issues.push({ code: "DUPLICATE_KEY", path: `@${i}` });
          top.keys.add(key);
        }
        top.expectKey = false;
      }
      i = j;
    }
  }
  if (issues.length > 0) return { value: undefined, issues };
  try {
    return { value: JSON.parse(text), issues: [] };
  } catch {
    return { value: undefined, issues: [{ code: "INVALID_JSON", path: "" }] };
  }
}

/** Parse untrusted spec text strictly, then apply the structural contract. */
export function validateSpecText(text: string, options: { mode: Mode }): SpecContractResult {
  const parsed = parseJsonText(text);
  if (parsed.issues.length > 0) {
    const done = finish(parsed.issues);
    return { ok: false, mode: options.mode, specSha256: null, canonicalBytes: null, ...done };
  }
  return validateSpecContract(parsed.value, options);
}
