// B5.1 (ADR-0006): one-shot, bounded, detached copy of JSON-like input.
// Each container is read once: Array.isArray and the prototype, then the own keys (or the length), then one property
// descriptor per key. B2 refuses accessor properties without calling them; B3/B4 copies call each getter once, like a
// single canonicalization read. Primitive leaves are kept as they are; functions and non-plain objects become inert
// stand-ins, so B1/B2 report the same codes as before for every plain input and never read the caller's objects again.
// No I/O, clock, randomness or dynamic code.
// A hostile Proxy can still run code inside its traps while it is being copied; only the copy is trusted afterwards.
import { canonicalize, JCS_MAX_DEPTH, pointer } from "../contract/jcs.ts";
import type { Issue } from "../contract/spec.ts";

/** Upper bound on visited values. No input this large fits the canonical-size bounds of B1 (64 KiB) or B2 (256 KiB). */
export const DETACH_MAX_NODES = 262_144;
/** B1 and B2 never look inside a container nested JCS_MAX_DEPTH deep, so deeper containers are copied empty. */
const COPY_DEPTH = JCS_MAX_DEPTH + 1;

const INERT_PROTO: object = Object.freeze(Object.create(null));
const inertObject = (): object => Object.freeze(Object.create(INERT_PROTO));
const inertFunction = Object.freeze(function inert(): void {});

export type Detached = { ok: true; value: unknown } | { ok: false; issues: Issue[] };

export interface DetachOptions {
  /** "refuse" (default, used by B2): accessor properties are refused without being called.
   *  "readOnce" (B3 and B4 copies): each getter is called exactly once. */
  accessors?: "refuse" | "readOnce";
}

class Refusal {
  readonly issue: Issue;
  constructor(code: Issue["code"], path: string) {
    this.issue = { code, path };
  }
}

/**
 * Copy `input` into fresh plain objects and arrays, reading every caller-owned property at most once.
 * Refuses accessor properties ("refuse" mode) and throwing proxy traps or getters (SCHEMA_INVALID), and inputs above
 * DETACH_MAX_NODES (BOUND_EXCEEDED at the root). Own "__proto__" keys stay ordinary own properties; holes stay holes.
 */
export function detachJsonLike(input: unknown, options: DetachOptions = {}): Detached {
  const readOnce = options.accessors === "readOnce";
  let nodes = 0;
  const budget = (n: number): void => {
    if (n > DETACH_MAX_NODES - nodes) throw new Refusal("BOUND_EXCEEDED", "");
  };
  const valueOf = (owner: object, d: PropertyDescriptor, path: string): unknown => {
    if ("value" in d) return d.value;
    if (!readOnce) throw new Refusal("SCHEMA_INVALID", path);
    return d.get === undefined ? undefined : Reflect.apply(d.get, owner, []);
  };

  const copyArray = (v: unknown[], path: string, depth: number): unknown[] => {
    const len: unknown = v.length;
    if (typeof len !== "number" || !Number.isSafeInteger(len) || len < 0) throw new Refusal("SCHEMA_INVALID", path);
    budget(len);
    const out: unknown[] = new Array(len);
    for (let i = 0; i < len; i++) {
      const d = Reflect.getOwnPropertyDescriptor(v, String(i));
      if (d === undefined) {
        nodes++;
        continue;
      }
      out[i] = copy(valueOf(v, d, pointer(path, i)), pointer(path, i), depth + 1);
    }
    return out;
  };

  const copyObject = (v: object, nullProto: boolean, path: string, depth: number): Record<string, unknown> => {
    const out: Record<string, unknown> = nullProto ? Object.create(null) : {};
    const keys = Reflect.ownKeys(v);
    budget(keys.length);
    for (const k of keys) {
      if (typeof k !== "string") continue;
      const d = Reflect.getOwnPropertyDescriptor(v, k);
      if (d === undefined || d.enumerable !== true) continue;
      const value = copy(valueOf(v, d, pointer(path, k)), pointer(path, k), depth + 1);
      Object.defineProperty(out, k, { value, enumerable: true, writable: true, configurable: true });
    }
    return out;
  };

  const copy = (v: unknown, path: string, depth: number): unknown => {
    budget(1);
    nodes++;
    if (typeof v === "function") return inertFunction;
    if (typeof v !== "object" || v === null) return v;
    let isArray: boolean;
    let proto: unknown = null;
    try {
      isArray = Array.isArray(v);
      if (!isArray) proto = Object.getPrototypeOf(v);
    } catch {
      throw new Refusal("SCHEMA_INVALID", path);
    }
    if (!isArray && proto !== Object.prototype && proto !== null) return inertObject();
    if (depth > COPY_DEPTH) return isArray ? [] : proto === null ? Object.create(null) : {};
    try {
      return isArray ? copyArray(v as unknown[], path, depth) : copyObject(v, proto === null, path, depth);
    } catch (e) {
      if (e instanceof Refusal) throw e;
      throw new Refusal("SCHEMA_INVALID", path);
    }
  };

  try {
    return { ok: true, value: copy(input, "", 0) };
  } catch (e) {
    return { ok: false, issues: [e instanceof Refusal ? e.issue : { code: "SCHEMA_INVALID", path: "" }] };
  }
}

/**
 * B3/B4 execution copy: one bounded single-read pass ("readOnce"), then a canonical JSON round trip.
 * Returns undefined when the value is not canonical JSON data, a getter or trap throws, or the size bound is exceeded.
 */
export function stableCanonicalCopy(v: unknown): unknown {
  const d = detachJsonLike(v, { accessors: "readOnce" });
  if (!d.ok) return undefined;
  try {
    return JSON.parse(canonicalize(d.value));
  } catch {
    return undefined;
  }
}
