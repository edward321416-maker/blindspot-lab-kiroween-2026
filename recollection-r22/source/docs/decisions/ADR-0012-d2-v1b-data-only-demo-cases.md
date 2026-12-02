# ADR-0012: D2-V1B, data-only demo cases on the same review path

Status: accepted for DEV1 D2-V1B / G2 (2026-11-19), local only. Parent: B09 `28f4e2e` (ADR-0011). Planning basis: `blindspot-lab-kiroween-2026` handoff branch `94e4a54` (`50_AUDITS/RECOLLECTION_FLOW_AUDIT_2026_CONTEST_GATES_20261118.md`, gate G2; `49_PLANS/...GENERALIZATION_GATE...`; `48_ALIGNMENT/...`). Main session only, no sub-agents, no model calls in the product.

## Context

`/demo` (ADR-0009) could show only the ARC-01 / ARC-02 pair. Its gate named `src:arc-02`, the field `serviceStatus`, its two values, the claim `clm:arc02-status`, the two source references and the receipt scenario token in code. G2 asks for an unfamiliar museum-style pair through exactly the same code: same contracts, B1-B5.2 chain, DemoEditorialReceipt v0.1 review, rights hold and renderer, with no source-specific branch.

## Decisions

1. **A demo case is data.** `viewer/demo-cases.json` (`demo-cases-0.1`) lists the cases. Each case names:
   - its fixtures: snapshot, rights register, experience spec, untrusted draft spec and editorial template;
   - the intake records, each with its record-type and status field;
   - the one field the S04 change control may rewrite: source, field, the citing claim, original and changed value;
   - the source whose rights the S04 rights controls act on;
   - the receipt scenario token (`createdForScenario`) and the authorship label of its editorial template.
2. **One loader, fail closed.** `loadDemoCases()` in `tools/local-viewer/server.ts` reads the catalog and every case fixture only if its exact path and SHA-256 are in `reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json`, frozen before any D2-V1B code. `caseProblems()` (`src/demo-editorial/demo.ts`, pure) checks every case closed against its own snapshot, register and spec:
   - unknown keys are refused;
   - every record field of an intake source must be declared in the register with a known text-rights value, and every declared field must exist;
   - the change target must hold the declared original value and be cited by the declared claim; the changed value must be different safe text;
   - the rights target must be an intake source; the authorship label and scenario token must be known shapes.

   Any problem stops the server from starting. The gate also withholds every question for a case that fails the check (`CASE_INVALID`). Editorial source references must cite a demo-owned declared field of an intake source and be declared once.
3. **The gate is unchanged in substance.** The ARC constants became case data; nothing else moved:
   - `DemoState.variant` (`ORIGINAL` | `CHANGED`) replaces the ARC value literal;
   - the integration-record label stays `D2-V1A`, so every ARC digest is byte-identical;
   - the receipt key set, the binding fields, `CLOSURE` and the view contract are unchanged. `createdForScenario` now carries the case's token, which verification requires.
4. **Legacy action names kept.** The closed per-case action set is frozen in D2-V1A. `SET_LEDGER_IN_SERVICE` now means "write the case's declared changed value" and `SET_LEDGER_NOT_RECORDED` means "write back its original value". The names are protocol identifiers, not field names. Renaming them would change a frozen contract.
5. **One session, one state per case.** `SELECT_CASE {action, caseId}` is the only new action, handled by `sessionAction()` before the unchanged `demoAction()`.
   - Each case keeps its own in-memory state. Switching never erases another case's revocation.
   - The selected case's state gets the next state version, so the patch A stale-answer fence and the B09 stream keep working across switches.
   - `RESET` resets the active case only.
6. **One rights authority over every case.** `rightsHeld()` (ADR-0010) is true while any case's rights are revoked, or restored but not re-reviewed. `/` and `/api/preview` show only the ARC D2-V0 catalog, but they are held for a museum-case revocation too. This is a conservative over-block: one rights authority, not a per-dataset dependency proof. The withheld page and the D2-V0 client name no source.
7. **The view gains trusted case copy, never record values.**
   - `case`: id, title, intro, authorship, scenario token, and the change and rights targets as register label plus field name.
   - `cases`: id, title, whether active, whether held.
   - Each intake source gains `sourceId` and `fields`: declared field names, their text-rights class and the claim locators (`claimId`, `start`, `end`) of the prepared spec. It never gains values.
   - The renderer checks these shapes (source references by pattern, not by an ARC list), shows a case selector, the authorship and the change target, and labels the trace with the editorial reference labels. The `/demo` shell copy is case-neutral.
8. **Authorship is labelled, not upgraded.**
   - ARC keeps `SYSTEM_OWNER_EDITORIAL_FIXTURE`.
   - The museum case is `DEVELOPER_SESSION_EDITORIAL_TEMPLATE`: fixed text written by the Kiro coding agent during this development session. It is not a runtime model generation and has had no human review.
   - Its untrusted draft spec `exh-acc-draft.json` was also developer-authored as an untrusted input, with no model call. B5.2 still answers NEEDS_REVIEW with zero blocks for it.

## The new case

`exh-acc-museum`: EXH-11, a fictional 1932 exhibition plan (`exhibitionStatus` `PROPOSED`), and ACC-24, a fictional 1935 accession register entry (`accessionStatus` `ACCESSIONED`, changeable to `LOAN_ONLY`). Both concern a fictional object OBJ-7731. The rights target is ACC-24.

- `rightsStatus` and `sourceVersion` are not record fields. Rights live in the register, as the B5.2 contract requires, and the version is the asset content SHA-256.
- Q1 asks whether the plan's status alone shows that the exhibition opened (depends on EXH-11).
- Q2 asks which record supports that the object entered the museum (depends on ACC-24).
- Feedback stays the neutral system copy.

## Consequences and limits

- An ACC-24 change also invalidates Q1, which depends only on EXH-11. The receipts bind the whole snapshot and adapter output (`WHOLE_EXPERIENCE_ON_ANY_SOURCE_OR_RIGHTS_CHANGE`). Selective invalidation is not claimed.
- The D2-V0 page `/` stays ARC-only. Its preview API and intake (`src/local-viewer/api.ts`, `viewer/render.js`) still name ARC sources, and were not generalised.
- A case can declare exactly one change field and one rights target, two questions and three options each (the frozen enums).
- Patch B (F3, receipt rights history), F6, F7, M15, B09's connection limit and its local-process availability limit remain open. The demo review is still self-asserted and the state is still shared by every local tab.
- `TYPECHECK_NOT_RUN`.

## Evidence

- `tests/d2_v1b/` (16 tests): museum case S01-S04 over HTTP, generalisation and fail-closed checks, the renderer on real answers. RED before code: 16 of 333 failed, all new.
- `tools/local-viewer/museum-qa.ts`: 12 checks in real headless Edge. It writes only to `--out`.
- Results are in the local D2-V1B report, outside the repository.
