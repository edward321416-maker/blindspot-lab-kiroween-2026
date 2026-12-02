// B4 trusted-harness integration: B1 text front end + contract -> B2 semantic/rights validator -> B3 runtime,
// with a compact deterministic evidence record. `mode` is a trusted function argument, never read from the spec.
// No I/O: no filesystem, network, clock or randomness. Wall-clock and local paths belong outside the record.
import { canonicalize, canonicalSha256, sha256Hex } from "../contract/jcs.ts";
import { parseJsonText } from "../contract/spec.ts";
import type { Mode } from "../contract/spec.ts";
import { run, RUNTIME_VERSION } from "../runtime/run.ts";
import type { RuntimeResult } from "../runtime/run.ts";
import { stableCanonicalCopy } from "../validator/detach.ts";
import { VALIDATOR_VERSION, validateText } from "../validator/validate.ts";
import type { ValidationResult } from "../validator/validate.ts";

export const EVIDENCE_VERSION = "b4-1";

export interface IntegrationRecord {
  evidenceVersion: string;
  validatorVersion: string;
  runtimeVersion: string;
  fixtureId: string;
  /** Mode set by the trusted harness for the run. */
  mode: Mode;
  /** specTextSha256: exact UTF-8 text given to the pipeline (null when the caller passed a parsed object).
   *  specSha256 / snapshotSha256: canonical hashes from the B2 report.
   *  scriptSha256: the single canonical copy of the script that integrate() handed to B3 (B5.1), null if not JSON. */
  inputs: { specTextSha256: string | null; specSha256: string | null; snapshotSha256: string | null; scriptSha256: string | null };
  /** The genuine B2 report for the validated inputs. */
  validation: { mode: Mode; verdict: string; codes: string[]; reportSha256: string; status: ValidationResult["status"] };
  /** What B3 received and re-derived. Its hashes come from its own fresh validation of the run inputs. */
  runtime: {
    suppliedReportSha256: string | null;
    specSha256: string | null;
    snapshotSha256: string | null;
    validationReportSha256: string | null;
    executed: boolean;
    error: string | null;
    reason: string | null;
    stateTrace: string[];
    finalState: string | null;
    terminalReached: boolean;
    firstErrorStep: number | null;
    stepCount: number;
    resultSha256: string;
  };
  historicallyVerified: false;
  publishable: false;
  publishBlockers: string[];
  /** SHA-256 of the canonical record without this field. Integrity of this record only. */
  recordSha256: string;
}

const hashOrNull = (v: unknown): string | null => {
  try {
    return canonicalSha256(v);
  } catch {
    return null;
  }
};

/** One bounded single-read copy of a caller value as plain JSON data, or undefined when it is not canonical JSON. */
const canonicalCopy = (v: unknown): unknown => stableCanonicalCopy(v);

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The reportSha256 a caller-supplied report claims: kept only in SHA-256 shape (64 lowercase hex), else null (B5.1).
 *  The shape says nothing about authenticity; B3 compares the whole supplied report with its fresh one. */
const claimedReportSha256 = (v: unknown): string | null => {
  try {
    const h = typeof v === "object" && v !== null ? (v as { reportSha256?: unknown }).reportSha256 : undefined;
    return typeof h === "string" && SHA256_HEX.test(h) ? h : null;
  } catch {
    return null;
  }
};

/**
 * Assemble a record from real B2 and B3 results. Used by integrate() and by tamper scenarios in tests, where
 * `supplied` is the (possibly edited) report that was handed to B3 instead of the genuine one.
 */
export function buildRecord(fixtureId: string, mode: Mode, specText: string | null, script: unknown,
  validation: ValidationResult, runtime: RuntimeResult, supplied: unknown = validation): IntegrationRecord {
  const reason = runtime.errorDetail !== null && typeof runtime.errorDetail.reason === "string" ? runtime.errorDetail.reason : null;
  const body = {
    evidenceVersion: EVIDENCE_VERSION,
    validatorVersion: VALIDATOR_VERSION,
    runtimeVersion: RUNTIME_VERSION,
    fixtureId,
    mode,
    inputs: {
      specTextSha256: specText === null ? null : sha256Hex(specText),
      specSha256: validation.specSha256,
      snapshotSha256: validation.snapshotSha256,
      scriptSha256: hashOrNull(script),
    },
    validation: {
      mode: validation.mode,
      verdict: validation.verdict,
      codes: [...validation.codes],
      reportSha256: validation.reportSha256,
      status: { ...validation.status },
    },
    runtime: {
      suppliedReportSha256: claimedReportSha256(supplied),
      specSha256: runtime.specSha256,
      snapshotSha256: runtime.snapshotSha256,
      validationReportSha256: runtime.validationReportSha256,
      executed: runtime.steps.length > 0,
      error: runtime.error,
      reason,
      stateTrace: [...runtime.stateTrace],
      finalState: runtime.finalState,
      terminalReached: runtime.terminalReached,
      firstErrorStep: runtime.firstErrorStep,
      stepCount: runtime.steps.length,
      resultSha256: runtime.resultSha256,
    },
    historicallyVerified: false as const,
    publishable: false as const,
    publishBlockers: [...validation.publishBlockers],
  };
  return { ...body, recordSha256: canonicalSha256(body) };
}

/**
 * Validate untrusted spec text against a trusted snapshot, then hand the strictly parsed value and the fresh report
 * to the B3 runtime. The runtime is always invoked so that its own gate is exercised; it refuses anything that B2
 * did not mark VALID (defence in depth). The strict parser's value is used, so duplicate keys cannot reach B3.
 * B5.1: the caller's script is read once, before anything else; B3 receives that copy and the record hashes it.
 */
export function integrate(fixtureId: string, specText: string, snapshot: unknown, script: unknown, options: { mode: Mode }): IntegrationRecord {
  const mode = options.mode;
  if (mode !== "STANDARD" && mode !== "UNIT_SMOKE") throw new TypeError("mode must be STANDARD or UNIT_SMOKE");
  if (typeof fixtureId !== "string" || fixtureId.length === 0) throw new TypeError("fixtureId must be a non-empty string");
  if (typeof specText !== "string") throw new TypeError("specText must be a string");
  const scriptCopy = canonicalCopy(script);
  const validation = validateText(specText, snapshot, { mode });
  const parsed = parseJsonText(specText);
  const runtime = run(parsed.issues.length === 0 ? parsed.value : undefined, snapshot, scriptCopy === undefined ? script : scriptCopy,
    { mode, validation });
  return buildRecord(fixtureId, mode, specText, scriptCopy, validation, runtime);
}

/** Canonical JSON of a list of records; used to compare evidence across runs byte-for-byte. */
export function canonicalEvidence(records: IntegrationRecord[]): string {
  return canonicalize(records);
}
