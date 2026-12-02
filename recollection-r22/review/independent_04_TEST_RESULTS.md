# 04 — Test results (G2)

All runs on 2026-11-23 KST, Node v24.14.0, Edge 158.0.4370.33 headless, from disposable copies under `work\`. `$R` = review directory.

## Regression suites

| Tree | Command | Exit | Result | Historical target |
|---|---|---|---|---|
| Original f5e52d4 (`work\ORIG_copy`, local clone) | `node --disable-warning=ExperimentalWarning --test --test-reporter=spec --test-reporter-destination=$R\evidence\node_original_f5e52d4.txt "tests/**/*.test.ts"` | 0 | 333/333 | (none stated) |
| RC2 (`work\RC2_copy`) | `pwsh -File work\R22_copy\tools\run-suite.ps1 -Root work\RC2_copy -Out evidence\suite_RC2_baseline -ToolList browser-qa,demo-qa,rights-qa,live-qa,museum-qa,static-qa,isolation-qa` | 0 | Node 342/342; Edge 20, 17, 10, 12, 12, 12, 9 (all exit 0, 0 fail) | 342; 20/17/10/12/12/12/9 — **reproduced** |
| R2.2 (`work\R22_copy\repo`) | `node … --test … "tests/**/*.test.ts"` (standalone) | 0 | 354/354 (12 s) | 354 — **reproduced** |
| R2.2 | `run-suite.ps1 -Root work\R22_copy\repo -Out evidence\suite_R22` (same 7 groups) | 0 | Node 354/354; Edge 20, 17, 10, 12, 12, 12, 9 | **reproduced** |
| R2.2 live site | `node tools/authoring/e2e-qa.ts --url http://127.0.0.1:8790/ --out $R\evidence\e2e_live` attempt 1 | 1 | 2/5 then abort. **Cause:** cold model load timed out (ollama log: "client connection closed before llama-server finished loading"); `evidence/e2e_live_attempt1_coldload_fail.log` | – |
| R2.2 live site | same, attempt 2 after a 42 s model warm-up (`/api/generate`, prompt "Reply with OK.", 4 tokens, loopback) | 0 | **15/15** | 15 — reproduced |

Note on attempt 1: when the model is cold, the product gives no specific feedback. The page fell back to NO_DRAFT after about 330 s. This is a usability gap (backlog item B6), not a safety failure: no draft was created.

## Review probe — `evidence/probe.ts` (unit level, real session/grounding code, TEST_SCRIPT provider)

`node --disable-warning=ExperimentalWarning probe.ts` → exit 0; output `evidence/probe_output.txt`.

| ID | Expected | Actual | Result |
|---|---|---|---|
| P1 | HOLD draft + revoke doc-a: no doc-a quote in view | view status `HOLD`; record text null; **doc-a quote present in `draft.questions[].evidence`** | **FAIL (defect)** |
| P2 | NEEDS_REVIEW draft + revoke: quote withheld | BLOCKED, withheld | PASS |
| P3a | review → CURRENT; repeated view identical | CURRENT; identical JSON | PASS |
| P3b | receipts keep generator; textKind MODEL_INTERPRETIVE | `TEST_SCRIPT:none`; MODEL_INTERPRETIVE | PASS |
| P3c | one-byte change → STALE, no visitor | STALE (SOURCE_CHANGED, B5_SOURCE_CHANGED_SINCE_BASELINE, DEPENDENCY_CLOSURE_UNPROVEN) | PASS |
| P3d | (observation) revert byte | CURRENT again (content-addressed receipt) | OBS |
| P3e | revoke + restore → STALE, no visitor | STALE (B5_RIGHTS_RESTORED_PENDING_REVIEW, RIGHTS_CHANGED) | PASS |
| P3f | edited claim → STALE | STALE TEXT_CHANGED | PASS |
| P3g | old receipt replay to VISITOR_SELECT refused | `VISITOR_NOT_CURRENT` | PASS |
| P4 MALFORMED_JSON | HOLD | HOLD, MALFORMED_JSON | PASS |
| P4 FABRICATED | HOLD | HOLD, QUOTE_FABRICATED | PASS |
| P4 CROSS_SOURCE | HOLD | HOLD, WRONG_SOURCE_REFERENCE ×2 | PASS |
| P4 NONUNIQUE | – | **invalid probe**: the chosen quote was actually unique, so NEEDS_REVIEW is correct; superseded by P5 | N/A (reviewer error) |
| P4 INJECTED_WORDING | HOLD | HOLD, QUESTION_INJECTION_SUSPECTED | PASS |
| P5 | quote appearing twice → AMBIGUOUS_QUOTE | AMBIGUOUS_QUOTE | PASS |
| P6 | finished generation for older records refused | STALE_GENERATION | PASS |

## Live browser walkthrough — `evidence/g1-driver.ts` (real gemma4:12b, Edge, 1440×900 and 390×844)

Positive pair: exit 0, 16/16 (`evidence/g1_positive_console.txt`, `g1_positive_log.json`).

| ID | Check | Result | Measured |
|---|---|---|---|
| G1-01 | NO_DRAFT; live provider named | PASS | "LIVE_MODEL · ollama-local · gemma4:12b · digest 6114515d63c1…" |
| G1-02 | live draft arrives | PASS | NEEDS_REVIEW, 11,363 ms wall |
| G1-03 | every quote equals record slice; highlights | PASS | 4 marks |
| G1-04 | visitor empty before review | PASS | "방문자 체험 없음…" |
| G1-05 | review → CURRENT; generator LIVE_MODEL:gemma4:12b; AI badge | PASS | 2 receipts |
| G1-06 | visitor play records 2 choices | PASS | automated 1,023 ms |
| G2-01 | one-byte change (doc-b `.`→`!`, 250→250 UTF-8 bytes, sha `5ff80e50…`→`e487eb98…`) → STALE, no visitor | PASS | SOURCE_CHANGED on both receipts |
| G2-02 | API without session token | PASS | HTTP 401 (server) |
| G2-03 | re-review → CURRENT, new reviewId | PASS | demo-review-2 |
| G2-04 | revoke doc-a → BLOCKED; 0 hits for 17 protected strings in DOM text, attributes, form values, title, AX tree | PASS | leaks [] |
| G2-05 | server view JSON contains none of them | PASS | – |
| G2-06 | restore → STALE, RIGHTS_RESTORED_PENDING_REVIEW, no visitor | PASS | log DEMO_OWNED→REVOKED→DEMO_OWNED |
| G2-07 | re-review: identical visitor questions/evidence/options | PASS | demo-review-3 |
| G1-07 | 1440: no h-overflow / clipped controls | PASS | scrollWidth 1440 |
| G1-08 | 390: no h-overflow / clipped controls | PASS | scrollWidth 390 |
| G2-08 | only same-origin requests; no page exceptions | PASS | 0 foreign |

Negative pair: exit 1, 14/16. G2-01 and G2-03 failed because **the driver's one-byte edit targets the text "보고했다."**, which exists only in the positive pair, so the edit was a NO_OP (before and after sha are identical, `1abb24dd…`). This is a review-harness defect, not a product failure. All other checks passed, including revoke (16 strings, 0 leaks), restore, 390 layout and same-origin traffic.

## HOLD + revoke browser reproduction — `evidence/hold-leak.ts`

The unmodified `startAuthoringServer` with the product's own `ScriptedProvider` (TEST_SCRIPT, no model call) ran on an ephemeral loopback port. It used a scripted response with one valid doc-a quote and one fabricated doc-b quote, which produces HOLD. Then doc-a was revoked. Result (`evidence/hold_leak_browser.json`, screenshot `11_…png`):

| Check | Result |
|---|---|
| state after revoke | `HOLD` (not BLOCKED) |
| doc-a source card hidden | yes |
| visitor empty | yes |
| revoked doc-a quote in DOM text | **yes** |
| revoked doc-a quote in AX tree | **yes** |
| in form values | no |

**Defect:** after withdrawal, the server still serves the withdrawn record's text to the creator page whenever the draft is in HOLD. Root cause: `session.ts:101` returns HOLD before the rights check, and `session.ts:251/263` withholds questions only when status is BLOCKED. Visitor output is not affected. Minimal fix (not applied, since code changes are out of scope): check rights before HOLD in `evaluate`, or set `held` when any record is REVOKED in `view`; then add a test "R22A S03b HOLD draft + revoke withholds quotes".

## Where each check runs

| Layer | Checks |
|---|---|
| Server (`authoring/server.ts`, `session.ts`) | Host/Origin/content-type/session-token gates; grounding; receipts; STALE/BLOCKED; rights-change voiding of late generations; view redaction |
| Browser (`web/app.js`) | textContent-only rendering; sequence/version guard against late answers; CSP `default-src 'none'` |
| Test harness | node suites, Edge QA groups, e2e-qa, review probe/driver/hold-leak |

Not in scope and **not claimed:** CDN or cache protection, multi-user server persistence, authenticated reviewers. The receipts are DEMO_ONLY (`authenticatedReviewer:false`, `publishable:false`).

## NOT_RUN

- Human visitor trial (3–5 minute target): NOT_RUN.
- `npm run typecheck`: TYPECHECK_NOT_RUN (no TypeScript compiler in the zero-dependency project).
- `authoring:live-eval` (`tools/authoring/live-eval.ts`): NOT_RUN. It is a multi-set live model evaluation; the G1 runs covered the live path.
- Network egress audit of the Ollama binary itself (beyond its loopback listener): NOT_RUN.
