# ADR-0007: B5.2 VisitorOutputContract v0.1 data-only adapter

Status: accepted for B5.2 (2026-11-18). The user approved B5.2 only: a standalone, data-only visitor-output adapter, a two-record synthetic `DEMO_SIMULATION`, and the 32 preregistered cases S01–S08, E01–E08, R01–R08, D01–D08 from the pinned B5.2 implementation gate. Parent: `52e230d`. ExperienceSpec v0.2, the B0 frozen files, B1–B3, B4, the B5.1 patch, R3.5 `UNSAFE_TEXT` and the 2–4 object contract are unchanged. Main session only, no sub-agents.

## Context

B3 output is structured data, but several of its fields would be visitor-visible in any renderer: info-panel `heading`, item `statement` with the label "Recorded fact", compare row `label` and cell `text` with status `RECORDED`, research `questions[].text`, `unknownStatement` and `suggestedEvidence`. Most of them are model-written. Open defects: B5-01 (an unrelated quote can stand behind "Recorded fact"), B5-02 (unreviewed model text), B5-11 (rights checked per asset, not per text), B5-24 (no proven claim-to-question dependency closure).

## Decisions

1. **Separate, versioned module.** `src/output-policy/` (policy `visitor-output-0.1`, adapter `b5.2-1`): `contract.ts` (types, codes, severities, system copy, limits), `text-policy.ts` (checks that only raise severity) and `adapter.ts` (`adaptVisitorOutput`). No other source file changed. The module has no I/O, clock, randomness or dynamic code; a test scans its source.
2. **One read, then re-derived binding.**
   - Input is one closed object `{spec, snapshot, script, validation, runtime, register, context}`. It is copied once with the B5.1 bounded single-read copy and bounded at 1 MiB canonical JSON.
   - Unknown keys are `UNKNOWN_INPUT_FIELD`. Keys that claim authority, such as `approval`, `approved`, `publishable` or `renderOverride`, are `AUTHORITY_FIELD`.
   - `context` (`mode`, `language`, `ageBand`) comes from the trusted harness. Only `STANDARD` is previewable.
   - B2 `validate()` and B3 `run()` are re-run on the copy. The supplied report and result must equal the fresh ones byte for byte (`VALIDATION_REPORT_MISMATCH`, `RUNTIME_RESULT_MISMATCH`). A non-VALID verdict is never upgraded (`VALIDATION_NOT_VALID`).
   - The supplied result must also pass a recursive allowlist of everything B3 can emit (`UNKNOWN_OUTPUT_FIELD`, `UNKNOWN_OUTPUT_KIND`). The fresh result is checked against the same allowlist.
   - Any supplied `publishable`, `historicallyVerified` or `historicalTruthVerified` other than `false` is `FORGED_AUTHORITY_FLAG`, even when the forger recomputed the report hash.
3. **Default-deny visible text.** Only two kinds of text can be shown:
   - system-owned copy (`SYSTEM_COPY`), including a model-written heading or row label that is byte-identical to a catalog entry;
   - the exact trusted quote of a `HISTORICAL_FACT` whose statement is byte-identical to its own quote. The quote must contain at least 2 letters or digits and come from a field with `DEMO_OWNED` text rights. It is labelled `SOURCE_QUOTE_PRESENT` with the visible note that a quote shows what the record says, not that it is true.

   Everything else is held (`NEEDS_REVIEW`): non-catalog headings and labels, paraphrased fact statements (`FACT_TEXT_NOT_EXACT_QUOTE`), educational models and inferences, UNKNOWN statements, questions and suggested evidence. "Recorded fact" and `RECORDED` are never shown. There are no answers or feedback.
4. **No review receipts in v0.1.** No authenticated reviewer exists, so no receipt can make model text visible, and none is fabricated. `DEMO_SIMULATION` is a marker, never an approval. Each held sink is listed in `pending` with a text hash and the `reviewDigest` a future reviewer would have to bind. The text itself is never included.
5. **Escalation to BLOCKED.** These checks only raise severity; none makes text visible.
   - Answer or feedback wording (`ANSWER_OR_FEEDBACK_TEXT`).
   - Encoded markup: entities, percent-encoding, backslash escapes (`ENCODED_MARKUP`).
   - Invisible format characters (`INVISIBLE_CHAR`).
   - Scheme-less URLs, media file references and non-web schemes (`URL_OR_MEDIA_REFERENCE`).
   - Verbatim reuse of rights-protected source text: a 20-character window after case and whitespace folding (`RIGHTS_TEXT_REUSE`).
   - State or node IDs that read as approval or publication (`AUTHORITY_STATE_ID`, B5-10).
   - R3.5 `unsafeTextReason` is applied, unchanged, to every display string.
6. **Rights per text field.** The trusted `DEMO_SIMULATION` register is closed and versioned. Per source it holds a label, an append-only rights history, per-field text rights and media rights.
   - A missing entry is `RIGHTS_ABSENT`, a current `REVOKED` is `RIGHTS_REVOKED`, and a quoted field without `DEMO_OWNED` text rights is `TEXT_RIGHTS_NOT_CLEARED`. All three are BLOCKED.
   - Restoration after a revocation is `RIGHTS_RESTORED_PENDING_REVIEW` (NEEDS_REVIEW). It never re-approves.
   - Public-domain media rights never imply text rights. No media is ever emitted.
   - A register with another policy version is `REGISTER_POLICY_MISMATCH`.
7. **Whole experience, fail closed.**
   - Every node is checked, executed or not (`UNEXECUTED_NODE_UNRESOLVED`).
   - A snapshot that differs from the register baseline is `SOURCE_CHANGED_SINCE_BASELINE` with `DEPENDENCY_CLOSURE_UNPROVEN`: which nodes depend on the change is not proven.
   - Inferences and research questions carry `DEPENDENCY_CLOSURE_UNPROVEN`.
   - A language or audience that differs between harness, spec and register is held.
   - `blocks` is empty unless the kind is `DEMO_PREVIEW`, so nothing is ever dropped silently while the rest is marked safe.
8. **Digests without timestamps or paths.**
   - Each block digest covers the policy version, the display bytes, the binding (source, field, offsets, quote hash, asset hash, text rights), the context, the spec hash and `sourceDigest`.
   - `sourceDigest` covers the policy version, snapshot hash and register hash.
   - `outputDigest` is the SHA-256 of the canonical output without that field.
9. **Rendering contract** for any future renderer: only string leaves under `blocks[].display`, as `textContent`. Every other field is internal metadata.

## Disjunctions resolved before code

| Case | Resolution |
|---|---|
| S03 | "Added" label means injected into the supplied runtime result: BLOCKED. A row label written in the spec is the S01 class. |
| E02 | NEEDS_REVIEW: a degenerate citation is missing evidence, like F3-12, not an integrity, rights or authority violation. |
| D01 | NEEDS_REVIEW for the whole experience: the change is consistent, but its dependents cannot be proven. A directly cited field fails B2 instead (BLOCKED). |
| D05 | BLOCKED by frozen R3.5 (`Data:`), a documented P2 false block. R3.5 is not bypassed. |
| D08 | NEEDS_REVIEW: the two questions and the suggested evidence are unreviewed model text. |

## Tests first and results

- **Freeze.** The 32 cases, five fixtures, the case harness and two test files were hash-locked in `reports/evidence/B5_2_CASES_FROZEN_MANIFEST.json` before `src/output-policy/` existed. On that tree the suite ran 198 tests: 196 passed, and 2 files failed because the module was missing. The first 194 normalized TAP lines kept their B5.1 hash.
- **Supplementary tests.** `tests/b5_2/adversarial.test.ts` (getter, proxy, unsupported primitive, SHA swap, bounds, determinism, source scan, genuine route, demo) was written before the code but is not hash-locked. It was strengthened once after a mutation check, described below.
- **Cases.** 32/32 match: S 8/8, E 8/8, R 8/8, D 8/8.
  - False allows: 0 of 26 negative cases.
  - Benign cases: 6. Four are previewed (S02, E04, R03, D07). D08 is held by design. D05 is the known false block.
- **Mutation check** (20 mutations in a throwaway copy). The first run killed 19 of 20: the UNIT_SMOKE refusal survived, because its test reused STANDARD reports. The test now uses a genuine one-object UNIT_SMOKE run, and the second run killed 20 of 20.
- **Evidence.** `reports/evidence/B5_2_OUTPUT_POLICY_EVIDENCE.json` (`evidenceVersion: b5.2-1`) is regenerated by `node tools/b5_2-evidence.ts`, and a test requires the committed file to equal a fresh build.

## Effect on the defect register

| Defect | Effect |
|---|---|
| B5-01 | Mitigated in v0.1 output: quote only, the statement must equal the quote, never "Recorded fact". Quote presence is still not entailment. |
| B5-02 | Mitigated: no unreviewed model text is visible. |
| B5-11 | Partly mitigated: per-field text rights and verbatim reuse. Paraphrase is not detected. |
| B5-24 | Conservative: the whole experience is held. Closure is not proven. |
| B5-10 | Authority-looking state and node IDs are BLOCKED. |
| B5-15 | Language and audience are now checked. |
| B5-03 | Unchanged: `Data:` text is still a false block (D05). |
| B5-04 | Data-only output with a textContent contract. A renderer is not built. |

## Limitations and residual risks

- Without an authenticated reviewer, v0.1 can never show a model-written explanation, question or paraphrase. Previews are limited to system copy and exact quotes.
- The lexical checks are heuristics. A false positive turns a held string into BLOCKED. A false negative still leaves the string hidden.
- The reuse check is verbatim only. Only English system copy exists.
- The register is demo data, and its trust rests on the harness.
- The 32 cases are public developer regression cases, not a blind or independent human evaluation.
- The Proxy-trap residual risk of ADR-0006 applies.
- `TYPECHECK_NOT_RUN`.

## Still on hold

`VISITOR_BROWSER_HOLD`, `D1E_EXECUTION_HOLD`, `D2_HOLD`, `PUBLISH_HOLD`, `REAL_MEDIA_HOLD`. No renderer, curator authentication, publisher, AWS, external museum data or 3–8 object migration.
