# Re:Collection D1-BUILD — Requirements (frozen at B0)

Status: approved scope **B0–B5 only** (explicit user approval in the Kiro session, 2026-11-17). Product status: CANDIDATE, not selected.
Basis: pinned GitHub handoff commit `8f13a4289140383067c13c7157bfba1b1a81da83` (see `docs/provenance.md`). The original Master Audit PDF and handoff ZIP were not readable on this machine; the user explicitly accepted this bounded specification as the development basis.

## R1. Scope

In scope:
- Isolated local repository with no remote.
- Node 24 native TypeScript (erasable syntax only) and zero npm dependencies.
- ExperienceSpec v0.2 contract, evidence and rights validator, four primitives with structured-data output only.
- Synthetic, self-authored fixtures and `node:test` tests.

Out of scope:
- D1E (A/B comparison, holdout execution) and D2 (curator UI, authentication, approval ledger, publisher).
- Browser rendering or browser tests.
- AWS, Bedrock or any other network call at build or run time.
- Real museum records or media, or any external download.
- GitHub remote, push, release, deployment, LICENSE selection.
- Optional packages (`typescript`, `ajv`) unless separately approved.

## R2. Contract (B1)

- R2.1 `schemaVersion` must equal `"0.2"`. Anything else, including `"0.1"`, is `REJECTED` with `UNSUPPORTED_SCHEMA_VERSION`. Backward compatibility is `BACKWARD_COMPAT_UNKNOWN`; no migration is implemented.
- R2.2 AI-owned top-level fields are `schemaVersion`, `specId`, `claims`, `plan`, `graph`. If `verification`, `curatorApproval` or `publication` appear in the input, the result is `REJECTED` with `PRIVILEGED_FIELD`. Any other unknown field at any level is `REJECTED` with `UNKNOWN_FIELD`.
- R2.3 Every input claim must have `status: "PROPOSED"`; otherwise `REJECTED` with `FORGED_STATUS`.
- R2.4 Every number must be a safe integer; otherwise `REJECTED` with `NON_INTEGER_NUMBER`. Strings must be well-formed UTF-16 (no lone surrogates); otherwise `INVALID_STRING`.
- R2.5 The canonical form is the integer-only JCS subset of RFC 8785, and hashes are SHA-256 of the canonical UTF-8 bytes. The implementation must reproduce `tests/fixtures/oracle/jcs-vectors.json` exactly. Hash equality proves identity of the canonical form only. It never proves historical accuracy or rights.

## R3. Evidence and rights (B2)

- R3.1 For every snapshot asset, recompute `SHA-256(JCS(content))` and compare with the declared `sha256`. On mismatch the result is `REJECTED` with `SOURCE_HASH_MISMATCH`, and validation stops.
- R3.2 A `HISTORICAL_FACT` needs `sourceId` and `locator`. A missing locator gives `NEEDS_MORE_EVIDENCE` with `MISSING_LOCATOR`. A quote-hash mismatch or out-of-range offsets give `NEEDS_MORE_EVIDENCE` with `LOCATOR_QUOTE_MISMATCH`.
- R3.3 An `EDUCATIONAL_MODEL` needs `sourceId`. An `INFERENCE` needs at least one existing claim in `derivedFrom`. An `UNKNOWN` needs no source. Unknown claim or source references give `REJECTED` with `INVALID_REFERENCE`.
- R3.4 The license allowlist is `CC0-1.0` and `PDM-1.0`. Any referenced asset with another license (`NoC-US`, `RESTRICTED`, `UNKNOWN`) gives `BLOCKED` with `RIGHTS_NOT_ALLOWLISTED`. Provider `SYNTHETIC_FIXTURE` is never publishable.
- R3.5 Any AI-authored display string (claim statement, plan text, primitive text parameter) that contains `<`, `>` or a URL scheme (`://`, `javascript:`, `data:`) gives `REJECTED` with `UNSAFE_TEXT`. Snapshot text is data only. It can never change validator configuration, tools, files, publication, or any verdict beyond its own evidence role.
- R3.6 Exceeding any bound in `design.md` §8 gives `REJECTED` with `BOUND_EXCEEDED`.

## R4. Primitives and runtime (B3)

- R4.1 Only the four preregistered primitives in `design.md` §4 are allowed; any other type gives `REJECTED` with `PRIMITIVE_NOT_ALLOWED`. Every node type must also be listed in `plan.allowedPrimitives`.
- R4.2 The runtime only executes a spec that the validator returned `VALID` for, with the same canonical hash. Otherwise it fails with `RUNTIME_REFUSED_UNVALIDATED`.
- R4.3 Runtime output is structured JSON data only. Runtime modules never execute HTML, JS or URLs, never use `eval`, `new Function` or dynamic import, and never access the network or filesystem.
- R4.4 The runtime is deterministic: the same (spec, snapshot, script) yields a byte-identical canonical result. A script longer than 50 steps fails with `STEP_LIMIT`.

## R5. Modes and end-to-end tests (B4)

- R5.1 `plan.objects` must contain 2–4 objects in `STANDARD` mode. Exactly 1 is allowed only when the trusted harness passes mode `UNIT_SMOKE` as a function argument. `UNIT_SMOKE` output is never publishable. A `mode` field inside a spec is `UNKNOWN_FIELD`.
- R5.2 The two-object synthetic E2E (validator plus runtime) and every oracle case pass. The full `node:test` run is executed twice, with identical canonical results.
- R5.3 Browsers, a real museum workflow, real rights review and human evaluation are not tested in D1-BUILD and are reported as `NOT_TESTED`.

## R6. QA and reporting (B5)

QA runs in a fresh session with the same model, labelled `SAME_MODEL`; it is not an independent review. The report covers commands, exit codes, failures, commit SHAs, model and effort evidence, and `/usage` checkpoints. The final verdict is `GO_FOR_D1E_PREP`, `HOLD` or `REWORK`.

## R7. Stop conditions

Stop on any of the following:
- An unapproved write, install or Git remote operation.
- A missing `/usage` checkpoint after B0, B1 or B2, or before approaching the soft or hard limit.
- Model or effort not confirmed before B1, or Auto/fallback active.
- Non-synthetic data.
- An invented v0.1 migration.
- Violation of the privileged-field separation, or acceptance of a model-authored approval record.
- A P0 security failure.
- Any weakening of oracle assertions. Oracle files are hash-frozen; changing one requires an ADR in `docs/decisions/` and an explicit manifest update.

## R8. Credits

The budget is incremental from the user-supplied `/usage` baseline: soft +220, hard +300 credits. The baseline numbers are recorded outside this repository. Stage envelopes: B0 30, B1 70, B2 70, B3 70, B4 40, B5 20. At the soft limit, stop and report trade-offs. At the hard limit, stop.
