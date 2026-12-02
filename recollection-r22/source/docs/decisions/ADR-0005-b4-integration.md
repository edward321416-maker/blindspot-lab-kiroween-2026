# ADR-0005: B4 synthetic integration decisions

Status: accepted for D1-BUILD B4 (2026-11-17). The frozen B0 files and the B0–B3 source and tests are unchanged. B4 adds `src/integration/pipeline.ts`, scenario helpers, tests and an evidence tool. This is a technical integration result on synthetic data, not a product demo.

## Decisions

1. **One pipeline over the real stages.** `integrate(fixtureId, specText, snapshot, script, { mode })` calls B1+B2 through `validateText()` (strict text front end, structural contract, semantics and rights), then the B3 `run()` with that fresh report. No stage logic is copied or changed.
2. **The runtime is always invoked.** `integrate()` calls `run()` even when B2 did not return `VALID`, so every scenario also exercises the B3 gate. The record shows B3's own refusal reason (defence in depth).
3. **B3 gets the strictly parsed value.** The runtime receives the value from `parseJsonText()`, or `undefined` when the strict scan found issues. Text with duplicate keys therefore cannot be re-read differently by B3 (F3-15, `INPUT_NOT_CANONICAL`). `parseJsonText()` already returns `undefined` when it finds issues, so the explicit guard is redundant by design; mutation M1 is equivalent.
4. **Mode comes only from the harness.** `mode` is a function argument. A spec cannot set it (F3-10). A `UNIT_SMOKE` report cannot authorize a `STANDARD` run (F3-19). No spec is valid in both modes (UNIT_SMOKE needs exactly one object, STANDARD needs 2–4), and the report also carries its mode.
5. **Evidence record `b4-1`.** One record per scenario:
   - fixture ID and harness mode;
   - input hashes: exact spec text, canonical spec, snapshot, script;
   - the genuine B2 report: mode, verdict, codes, report hash, status;
   - what B3 received and re-derived: supplied report hash, fresh spec, snapshot and report hashes, error, reason, state trace, final state, step count, result hash;
   - `historicallyVerified: false`, `publishable: false`, publish blockers, and `recordSha256` over the rest of the record.

   Wall clock, local paths and environment data are excluded. Test-run metadata (times, exit codes, raw-log hashes) stays outside the digest.
6. **Tamper scenarios** call `validate()` and `run()` separately, like a caller who edits the inputs or the report between the two calls. The record keeps the genuine B2 report, so the evidence shows what changed: the spec (F3-05, F3-06), the report (F3-16, F3-17), the snapshot (F3-18) or the mode (F3-19).
7. **Frozen scripts only.** F1, F2 and the step-limit case use the frozen oracle scripts R04, R01 and R03. B4 adds no `user:` events and no primitive behaviour. These three scenarios reproduce the B3 evidence exactly: error, trace, spec, snapshot and report hashes, and result hash.
8. **The evidence file is generated, never edited.** `tools/b4-evidence.ts` writes `reports/evidence/B4_INTEGRATION_EVIDENCE.json`. A test fails if the committed file differs from a fresh build.

## Known limitations kept visible

- `SOURCE_BOUND_NOT_ENTAILED` (F3-12). A locator that resolves to an unrelated field (the quote "No" from `notes`) passes B2, and the run completes. `sourceBound` only means the quoted bytes exist at the locator. `historicallyVerified` stays `false`. An entailment check is out of scope for B4 and must not be added to B2 silently.
- `P2_OVERBLOCKING` (F3-13). "Data: the record lists a date." is refused by `UNSAFE_TEXT`. It is not bypassed.
- Rights results only concern synthetic rights evidence on synthetic assets.
- `OUTPUT_LIMIT` is covered by B3 unit tests only. The frozen specs cannot reach 256 KiB through the integrated path.

## Research alignment (gaps only; no contract change)

Checked against `20_ALIGNMENT/B3_COMPLETE_B4_PRODUCT_RESEARCH_GATE_20261117.md` at commit `d53c73e`. The ADR-0004 table still applies, and B4 changes none of it:

- ARCHIVE DETECTIVE with 3–8 objects versus the frozen 2–4 contract: L2 change candidate, pending a user decision.
- No choice or feedback primitive. B4 keeps the no-feedback result.
- Research 3.7 indirect dependency closure: not achieved; open research gate.
- Research 3.6 selective revalidation: not implemented. Every run re-validates in full.
- Research 3.8 empirical falsification: not executed here.
- Research holdouts: none imported.
