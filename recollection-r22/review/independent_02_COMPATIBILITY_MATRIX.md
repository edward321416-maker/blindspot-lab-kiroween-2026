# 02 — Compatibility matrix (G0)

Code base: R2.2 repo `d36cf13`. Paths are relative to `repo/`. Test IDs: `R22A *` = `tests/authoring/authoring.test.ts`; `E*` = `tools/authoring/e2e-qa.ts` (live Edge); `P*` = review probe (`evidence/probe.ts`); `G1-*/G2-*` = review browser driver (`evidence/g1-driver.ts`).

## Seam chain

| # | Seam | Status | Evidence (file:line) | Tests |
|---|---|---|---|---|
| 1 | Synthetic input → two `SourceRecord`s (docId assigned by system) | EXISTS | `authoring/contract.ts:24`, `grounding.ts:24` `recordProblems`, `session.ts` `SET_RECORDS` | R22A G01, G1-01 |
| 2 | Source snapshot / hash / rights | EXISTS | `grounding.ts:163` `sourceSetSha256` (JCS over all records); `bridge.ts` `buildSnapshot` (v0.2, per-asset sha256, CC0 synthetic rights URI), `buildRegister` (visitor-output-0.1, rights history) | R22A S02/S03, P3c, G2-01 |
| 3 | Local `GeneratorProvider` / gemma4:12b | EXISTS | `provider.ts:14` interface; `provider.ts:44` refuses non-loopback host; `server.ts:118` listens 127.0.0.1; digest from `/api/tags` | R22A P01, H01, E01–E02, G1-02 |
| 4 | `GeneratedDraftV1` (untrusted) | EXISTS | `contract.ts:45`; status `NEEDS_REVIEW`/`HOLD`; `textKind: "MODEL_INTERPRETIVE"` (`contract.ts:42`) | R22A G04/G06 |
| 5 | Exact quote matching | EXISTS | `grounding.ts:69` `locateQuote`: exact UTF-16 substring, unique per record (`:80` AMBIGUOUS), wrong record (`:88`), mutated/fabricated, instruction-span refusal (`:84`) | R22A G01–G03/G05, P4, P5, G1-03 |
| 6 | authoring-0.1 adapter → B1 ExperienceSpec v0.2 | EXISTS | `bridge.ts` `specText` (schemaVersion 0.2; quote spec + draft spec with `research-task@1`, `bridge.ts:71`) | R22A S01, E13 |
| 7 | B2 validator | EXISTS (unchanged) | `bridge.ts:90` `runChain` → `src/validator/validate.ts` `validateText` | E13 (B2 VALID) |
| 8 | B3 runtime | EXISTS (unchanged) | `runChain` → `src/runtime/run.ts` `run` | node suite |
| 9 | B4 evidence / receipts | EXISTS (unchanged) | `runChain` → `src/integration/pipeline.ts` `integrate`; cross-checks B4/B5 report hashes (`chainProblems`) | node suite |
| 10 | Author editing / review receipt | EXISTS | `session.ts` `EDIT_QUESTION` (wording only; evidence not editable), `DEMO_MARK_REVIEWED` (`:178`) creates `authoring-receipt-0.1` binding text, options, evidence, snapshot, register, quote spec, B5.2 output digest, draft hash, generator | R22A S01/S02, E05/E06, G1-05 |
| 11 | B5.2 safe visitor output | EXISTS (unchanged) | `src/output-policy/adapter.ts:455` `adaptVisitorOutput`; quote spec → `DEMO_PREVIEW`; draft spec → model wording held as `UNREVIEWED_MODEL_TEXT` (`adapter.ts:370`) | E13 |
| 12 | Mutation / revocation fail-closed | EXISTS, **one gap** | `session.ts:94` `evaluate`; `server.ts:109` late result voided on rights change; `acceptDraft` (`:135`) refuses older records. **Gap:** `evaluate` returns `HOLD` (`:101`) before checking rights, and `view` withholds draft questions only when `status === "BLOCKED"` (`:251`, `:263`) | R22A S03/S04, P1 (**FAIL**), hold-leak browser (**leak confirmed**), G2-04/05 (pass for NEEDS_REVIEW/CURRENT) |

## Independent verification items (packet §2)

| # | Requirement | Result | Basis |
|---|---|---|---|
| 1 | AI-origin stays marked after human review | PASS | Receipt `generator: "LIVE_MODEL:gemma4:12b"` (`session.ts:85`); `textKind` stays `MODEL_INTERPRETIVE` after edit; visitor badge "DEMO_ONLY · 데모 검토된 AI 초안 질문 (학예사 승인 아님)" (`web/app.js:249`). Observation: human-edited wording is not distinguished from unedited model wording (no `HUMAN_EDITED` marker); it is never relabelled as human-authored. |
| 2 | `UNREVIEWED_MODEL_TEXT` cannot reach a visitor sink via an alternate path | PASS (with design note) | The visitor block is built only when `ev.status === "CURRENT"` (`session.ts:269`). The visitor question text comes from `state.edited` gated by authoring receipts, **not** from B5.2 output (B5.2 keeps holding it). This alternate path is deliberate (ADR-0015) and receipt-bound; unreviewed or stale text was never visible (G1-04, G2-01, G2-06, P3c/e/f). `VISITOR_SELECT` refuses non-CURRENT state / old receipt (P3g). |
| 3 | Unique quote ↔ source version/hash/offset; exact quote ≠ historical truth | PASS (with caveat) | Each evidence item carries docId, field, UTF-16 `start/end`, `quoteSha256`; draft binds `sourceSetSha256`; receipts bind snapshot sha. UI states "인용은 기록에 그 글이 있다는 뜻일 뿐, 사실이라는 뜻이 아닙니다"; flags `historicalTruthVerified:false`. **Caveat:** the bridge registers quotes as `claimKind: "HISTORICAL_FACT"` with `status: "PROPOSED"` (`bridge.ts:56–58`) to satisfy B1; the label is engine-internal but semantically overstates. **Caveat 2 (observed in live content):** option wording labelled `RECORDED_VALUE` is not verified; Q1-A in the positive run says more than its quote (see 03). |
| 4 | Changed source / edited claim / changed rights / replayed async invalidate | PASS | One-byte (`.`→`!`, same UTF-8 length) → STALE SOURCE_CHANGED (G2-01, P3c); edit → TEXT_CHANGED (P3f); revoke → BLOCKED (G2-04); late generation after source change → STALE_GENERATION (P6), after rights change → STALE_GENERATION_RIGHTS_CHANGED (R22A S04). Observation: reverting the byte re-validates the earlier receipt (content-addressed, P3d); this is consistent with byte-identity binding, not a bypass. |
| 5 | Frozen B0–B5.2 signatures/tests/claims not rewritten | PASS | `src/` byte-identical to f5e52d4; B0 frozen manifest 9/9; RC2 Node 342 reproduced, R2.2 = 342 + 12 authoring tests = 354. |
| 6 | Five-block engine / F1–F5 classes | FUTURE_ADAPTER_REQUIRED | No Narrative, Source Explorer, Evidence Compare, Judgment or Evidence Feedback block types; no F1–F5 semantic evidence classes; only 3 stances. Not an R2.2 regression. Whole-experience invalidation is preserved (any change voids all receipts; B5.2 reports `DEPENDENCY_CLOSURE_UNPROVEN`). |

## Source-ID mapping

R2.2 uses `doc-a`/`doc-b` (UI), `src:doc-a`/`src:doc-b` (spec/snapshot), claim IDs `clm:ev-q1-e1…`, `clm:title-doc-a`. Archived prototype IDs `ARC-P01/ARC-L02` and planning IDs `ARC-01/ARC-02` do **not** occur in the authoring path; the fixed RC2 demo cases (ARC/EXH-11/ACC-24) remain separate in the D2 viewer. No translation is performed, so no mapping test is required now; any future join needs an explicit mapping test.

## Five-block FUTURE seams

| Proposed block | Nearest R2.2 element | Status |
|---|---|---|
| Narrative (story hook) | none (header text only) | FUTURE_ADAPTER_REQUIRED |
| Source Explorer | source cards with `<mark>` highlights (not interactive) | FUTURE_ADAPTER_REQUIRED |
| Evidence Compare | `compare-cards@1` with title row only | FUTURE_ADAPTER_REQUIRED |
| Judgment | 3 stance options, "맞고 틀림 판정 없음" | FUTURE_ADAPTER_REQUIRED |
| Evidence Feedback | neutral "선택한 근거를 기록했습니다" acknowledgement | FUTURE_ADAPTER_REQUIRED |

Recommended path (unchanged from packet §8): additive `BlockDraft → existing ExperienceSpec` adapter; keep whole-experience invalidation.
