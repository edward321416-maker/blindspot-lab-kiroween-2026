# ADR-0009: D2-V1A reviewed synthetic two-question investigation

Status: accepted for D2-V1A (2026-11-18). The user approved D2-V1A only: local-only implementation of the reviewed synthetic two-question demo, with incremental stage credits. Specification pinned at `22dcc71d`. Parent: D2-V0 `cadfc12`. No B0–B5.2 or D2-V0 source, test, oracle, fixture or evidence file changed, except for a minimal, additive extension of the D2-V0 server routes. Main session only, no sub-agents.

## Decisions

1. **Separate, additive gate.** `src/demo-editorial/` defines `DemoEditorialReceipt v0.1` and `ReviewedDemoQuestionView v0.1` (`contract.ts`) and a pure state machine and gate (`demo.ts`). Neither file has I/O, a clock or randomness, and a test scans them.
   - B5.2 is not bypassed or changed. Its unreviewed model questions (`arc-demo`) stay NEEDS_REVIEW with zero blocks and six pending sinks. The demo reports that status but never uses those strings.
2. **Questions come from trusted editorial copy.** `viewer/demo-editorial.json` holds the two fixed Korean questions, the options and the learning goal. It was hash-locked in the D2-V1A manifest before code. Option templates take the current field value from the trusted snapshot. A question is shown only if:
   - B5.2 returns DEMO_PREVIEW and the D2-V0 guard passes;
   - every evidence card has a matching B5.2 safe quote (the source witness);
   - two current receipts exist.

   The browser never falls back to spec questions, run traces or `suggestedEvidence`.
3. **Receipt binding.** A receipt binds:
   - the exact question text hash and the option set (choice id, stance, text);
   - the evidence references and quote hashes;
   - the snapshot hash, the rights register hash, the spec hash and the B5.2 output digest;
   - the output and editorial policy versions, the language (`ko`), the learning-goal digest and the declared dependencies.

   It carries `demoOnly:true`, `humanReviewed:false`, `publishable:false` and `historicalTruthVerified:false`. It is an integrity record, not a signature, identity, approval or publication.
   - Any binding difference makes the receipt stale and reports a reason code.
   - Extra keys such as `approved` are rejected by shape.
4. **Conservative invalidation.**
   - Any source or rights change invalidates both receipts and clears the recorded choices.
   - Restoring rights stays NEEDS_REVIEW until a fresh demo review. A byte-identical rewrite keeps every digest.
   - A demo review (`DEMO_MARK_REVIEWED`) must carry the digest of the drafts it shows. It is refused while rights are revoked or when the drafts changed. It re-prepares the B5.2 inputs for the current source version: the cited ledger claim is re-bound deterministically, the baseline is the current snapshot and the rights history starts fresh. B2, B3 and B5.2 then validate everything again unchanged.
   - Rights restoration alone never re-approves.
5. **Visitor choices** accept only enumerated question, choice and evidence ids plus the current receipt digest; a replayed or stale digest is 409. The event holds ids and digests only. The only feedback is the system copy "선택한 근거를 기록했습니다" and "두 질문을 탐험했습니다". There is no correctness judgement.
6. **HTTP.** The D2-V0 server gains `GET /demo`, three exact assets and `POST /api/demo`. The new routes use the same exact Host, Origin, CSRF token, content type, 1 KiB body cap, CSP, `no-store`, no CORS and no cookies. Requests are closed objects of allowlisted actions. State is in memory only, one per process. An internal failure answers 500 with no content.
7. **Client.** `viewer/demo-render.js` renders typed views only, with `createElement`/`textContent` and fixed attributes.
   - It validates every response and its digest before building any node.
   - Every non-visitor action clears all dynamic regions synchronously.
   - Responses that are not the latest are ignored, and a 409 triggers one resync.
   - The S04 change controls are static in `viewer/demo.html`. After re-rendering, focus returns to the same control or to the screen heading.

## Tests first and results

- **Freeze.** `tests/fixtures/d2_v1a/D2_V1A_CASES.json` (24 cases Q01–Q06, E01–E06, R01–R06, U01–U06) and `viewer/demo-editorial.json` were hash-locked in `reports/evidence/D2_V1A_CASES_FROZEN_MANIFEST.json` before implementation. The manifest also lists the inputs and the earlier manifests. B5.2-level expected values come from the actual chain.
- **RED run before code.** 280 tests: 263 passed and 17 failed, all of them new D2-V1A tests.
- **Node layer.** 30 tests in `tests/d2_v1a/`. 26 cover the frozen cases. 4 supplementary adversarial tests were added after the first mutation check.
- **Mutation check** (16 mutations). 11 killed, then 14 after the supplementary tests, then 15 after the late-response test was made validation-failing. The remaining mutation removes a redundant revocation check in the draft builder, which a second check in the same function still enforces, so it is equivalent.
- **Browser layer.** Edge 157 headless over CDP: 17 cases. The first run passed 16/17: R01 failed because the label of a static button contained the text `NOT_RECORDED` while rights were revoked. After relabelling, the second run passed 17/17. Q03, Q04, Q05, E01, E02, E04 and R04 are node-layer only.
- **Visual record.** 15 screenshots and a 4-page Korean visual QA PDF, printed by the same browser from a local HTML page. Both stay outside the repository. Their SHA-256 values are in `reports/evidence/D2_V1A_BROWSER_QA.json`.

## Limitations

- The demo review is self-asserted. Any local process can reach the loopback port; this is not authentication.
- Questions and options are fixed fictional copy. They are not checked for historical entailment.
- Paraphrase rights, independent human review, a full source-to-feedback closure, real curator approval, real data and publishing are all absent.
- The browser checks are measured checks, not a WCAG certification.
- `TYPECHECK_NOT_RUN`.

## Still on hold

D2-V1B, D1E, the 3.17 collector, real museum data or media, authenticated curators, public hosting, AWS, GitHub push and deployment.
