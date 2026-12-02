# ADR-0006: B5.1 snapshot and evidence-integrity patch

Status: accepted for B5.1 (2026-11-18). The user authorized B5.1 only: B5-05, B5-06 and B5-07, with optional B5-17 test reporting. Parent: B5 `b112c6a`. The frozen B0 files, the 164 historical B0–B4 tests and every historical evidence file are unchanged. The first 164 normalized TAP lines still hash to `0452a870…45d1`.

**Erratum 1 (2026-11-18, docs only).** As committed in `1018365`, this ADR called the B5.1 challenge sub-agent `SAME_MODEL`. That was false. The sub-agent log shows `claude-opus-5.5` for 8 reasoning events, then `claude-opus-4.8` for 15. This is `SUBAGENT_MIXED_MODEL`, a `MODEL_POLICY_VIOLATION`. The challenge section below is corrected. The original wording is preserved in commit `1018365`. Details and audit pointers are in [ADR-0006 erratum 1](ADR-0006-erratum-1-challenge-model-provenance.md).

## Decisions

1. **One bounded, detached, single-read copy** (`src/validator/detach.ts`).
   - `detachJsonLike` reads each container once: `Array.isArray` and the prototype, then the own keys or the length, then one property descriptor per key. It returns fresh plain objects and arrays.
   - The copy is bounded at 262,144 visited values (`BOUND_EXCEEDED` at the root). No input that large fits the B1 (64 KiB) or B2 (256 KiB) canonical bounds.
   - Containers deeper than 33 levels are copied empty. B1 and B2 never look inside a container at depth 32 or more, so their reports do not change.
   - Primitive leaves are kept. Functions and non-plain objects become inert stand-ins, which B1 and B2 reject with the same codes as before. Own `__proto__` keys stay own properties, and holes stay holes.
   - Accessors: B2 refuses them as `SCHEMA_INVALID` at the property path, without calling them. The B3 and B4 copies (`stableCanonicalCopy`) call each getter exactly once, then round-trip through canonical JSON.
   - A throwing proxy trap or getter yields `SCHEMA_INVALID` in B2 and a failed copy in B3 and B4. It never escapes as an exception.
2. **B2 (B5-06).** `validate()` copies the spec and the snapshot; `validateText()` copies the snapshot, and the spec comes from the strict text parser. Every check and both hashes in a report are computed from those copies, so one report describes one input snapshot. A snapshot that cannot be copied is reported with the `#snapshot` prefix and short-circuits. A spec that cannot be copied is reported like a spec-text parse failure.
3. **B3 (B5-05).** `run()` reads `options.mode` and `options.validation` once each. It copies the script before the spec and the snapshot, and checks `STEP_LIMIT` twice: on the caller's array as a fast path, and on the copy that executes. All B3 copies are bounded. A script too large to copy fails closed with `SCRIPT_INVALID` / `NOT_CANONICAL`.
4. **B4 (B5-07).** `integrate()` copies the caller's script once, before validation, passes that copy to B3, and hashes the same copy into `inputs.scriptSha256`. The hash is `null` when the script is not canonical JSON or is too large. `runtime.suppliedReportSha256` is kept only in SHA-256 shape (64 lowercase hex characters), otherwise `null`. Shape is not authenticity: B3 still compares the whole supplied report with its fresh one.
5. **Version labels unchanged** (`b2-1`, `b3-1`, `b4-1`). For every canonical JSON input, the outputs are byte-identical:
   - the committed B4 evidence regenerates to `3bcb03e5…`;
   - B1–B3 evidence and the frozen oracle regenerate byte-identically;
   - a 65-case differential test against the B5 baseline showed 0 differences.

   The new evidence file `reports/evidence/B5_1_INTEGRITY_EVIDENCE.json` carries `evidenceVersion: b5.1-1`.
6. **Tests first.** The B5.1 scenarios and meta tests were written before the source change and run against B5: 190 tests ran and 17 failed, all of them new B5.1 tests. B12 was excluded from that run because B5 walks about 2^32 nodes on its input. Scenarios A08, C06 and C07, added after the fresh-session challenge (see erratum 1), were observed on an unpatched B5 copy. The pre-fix logs are kept outside the repository.
7. **B5-17.** Historical test titles are unchanged. New titles start with `B5.1`. `reports/evidence/B5_1_TEST_RUNS.json` gives every test an identity of the form `stage/file#ordinal`.

## Behaviour changes, for non-canonical in-process inputs only

- An accessor property in a B2 input now gives `REJECTED` `SCHEMA_INVALID`. Before, it was read, possibly with a different value each time.
- A throwing proxy trap in a B2 input now gives a `REJECTED` report. Before, the exception escaped.
- An input with more than 262,144 values now gives `BOUND_EXCEEDED` at the root. Before, it was walked, in some shapes exponentially.
- B3 now applies the 50-step bound to the copy it executes. Before, scripts that lied about their length or grew during the run executed up to 1,964 steps (observed).

## Residual risks

- An in-process Proxy can still run code inside its traps while it is copied, for example by building a large `ownKeys` list before the size bound is checked. Only the copy is trusted afterwards.
- B1 `validateSpecContract` and `validateSnapshotContract` still read their argument more than once. Use B2 `validate()` or `validateText()` when the verdict must be binding.
- Copies are bounded; larger inputs fail closed.

## Unchanged and still blocking

B5-01, B5-02 and B5-11 (P1), R3.5 `UNSAFE_TEXT`, the 2–4 object contract, and the OAP output adapter are all unchanged. Visitor-facing output, real museum data and publishing stay blocked.

## Fresh-session challenge (corrected by erratum 1)

A fresh sub-agent session reviewed the patch.
- Its log shows `claude-opus-5.5` for the first 8 reasoning events and `claude-opus-4.8` for the remaining 15. It is `SUBAGENT_MIXED_MODEL` and a `MODEL_POLICY_VIOLATION`: neither same-model evidence nor an independent human review.
- It reported no broken claim. Its findings and their resolution:

| Finding | Resolution |
|---|---|
| F1: this ADR was missing | Written (this file) |
| F2: unbounded canonicalization in the B3/B4 copies | Fixed with `stableCanonicalCopy`; scenarios A08, C06 and C07 |
| F3: `ownKeys` materializes the key list before the bound is checked | Kept as a residual risk |
| F4: imprecise comment | Fixed |

The main session (`claude-opus-5.5`) re-ran the sub-agent's probes on the final patch (`MAIN_SESSION_REVALIDATED`). Every claim held, and the 65-case differential showed 0 differences. `B5_1_PATCH_PASS` rests on the main-session tests and this replay. It is not retroactive compliance for the sub-agent.
