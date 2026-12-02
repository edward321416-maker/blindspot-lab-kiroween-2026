// Integer-only JCS subset (RFC 8785) and SHA-256. design.md §7.
// Keys are sorted with the default Array.prototype.sort, which compares UTF-16 code units (RFC 8785 §3.2.3).
// Strings are serialized with JSON.stringify, which RFC 8785 §3.2.2.2 adopts. Numbers must be safe integers,
// so the ECMAScript number serialization question in RFC 8785 §3.2.2.3 reduces to String(n); String(-0) is "0".
import { createHash } from "node:crypto";

export type JcsErrorCode = "NON_INTEGER_NUMBER" | "INVALID_STRING" | "UNSUPPORTED_VALUE" | "BOUND_EXCEEDED";

export class JcsError extends Error {
  readonly code: JcsErrorCode;
  readonly path: string;
  constructor(code: JcsErrorCode, path: string) {
    super(`${code} at ${path === "" ? "/" : path}`);
    this.name = "JcsError";
    this.code = code;
    this.path = path;
  }
}

/** Maximum container nesting. Prevents stack exhaustion on hostile input. */
export const JCS_MAX_DEPTH = 32;

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** RFC 6901 JSON Pointer segment append. */
export function pointer(path: string, key: string | number): string {
  return `${path}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

function encode(v: unknown, path: string, depth: number, out: string[]): void {
  if (v === null) {
    out.push("null");
    return;
  }
  switch (typeof v) {
    case "boolean":
      out.push(v ? "true" : "false");
      return;
    case "number":
      if (!Number.isSafeInteger(v)) throw new JcsError("NON_INTEGER_NUMBER", path);
      out.push(String(v));
      return;
    case "string":
      if (!v.isWellFormed()) throw new JcsError("INVALID_STRING", path);
      out.push(JSON.stringify(v));
      return;
    case "object":
      break;
    default:
      throw new JcsError("UNSUPPORTED_VALUE", path);
  }
  if (depth >= JCS_MAX_DEPTH) throw new JcsError("BOUND_EXCEEDED", path);
  if (Array.isArray(v)) {
    out.push("[");
    for (let i = 0; i < v.length; i++) {
      if (i > 0) out.push(",");
      encode(v[i], pointer(path, i), depth + 1, out);
    }
    out.push("]");
    return;
  }
  if (!isPlainObject(v)) throw new JcsError("UNSUPPORTED_VALUE", path);
  const keys = Object.keys(v).sort();
  out.push("{");
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!k.isWellFormed()) throw new JcsError("INVALID_STRING", pointer(path, k));
    if (i > 0) out.push(",");
    out.push(JSON.stringify(k), ":");
    encode(v[k], pointer(path, k), depth + 1, out);
  }
  out.push("}");
}

/** Canonical JSON text. Throws JcsError for values outside the integer-only subset. */
export function canonicalize(value: unknown): string {
  const out: string[] = [];
  encode(value, "", 0, out);
  return out.join("");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalize(value));
}
