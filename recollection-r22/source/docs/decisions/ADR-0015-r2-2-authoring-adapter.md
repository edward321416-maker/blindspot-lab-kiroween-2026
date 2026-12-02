# ADR-0015: R2.2 authoring adapter for model-generated questions (authoring-0.1)

Status: used for a private R2.2 authoring MVP (2026-11-22). Public release not authorized. Parent: RC2 `05aeffe`. (ADR-0014 is used by the separate RC3 presentation-layer track.)

## Contract discovery

| Stage | Source | Finding for model-generated questions |
|---|---|---|
| B1 ExperienceSpec v0.2 | `src/contract/spec.ts` | Claims carry locators `{field, start, end, quoteSha256}` (UTF-16 offsets, start ≤ 999, end ≤ 1000). `research-task@1` questions are free text (≤ 160) tied to an UNKNOWN claim. Snapshot assets must be `SYNTHETIC_FIXTURE`, CC0-1.0, synthetic rights URI. |
| B2 validator | `src/validator/validate.ts` | A HISTORICAL_FACT claim's statement must equal the exact quote. The asset hash is `canonicalSha256(content)`. A changed byte fails the locator check. |
| B3 runtime, B4 record | `src/runtime/run.ts`, `src/integration/pipeline.ts` | Unchanged allowlisted primitives. B4 binds B2 and B3 hashes. |
| B5.2 visitor output | `src/output-policy/adapter.ts` | Only exact, rights-cleared quotes reach visitors. Research-task question text is `UNREVIEWED_MODEL_TEXT` and holds the output at NEEDS_REVIEW. RIGHTS_REVOKED blocks. A restore gives RIGHTS_RESTORED_PENDING_REVIEW. A changed source gives SOURCE_CHANGED_SINCE_BASELINE. |
| D2-V1A/B demo review | `src/demo-editorial/*` | Questions must come from a trusted editorial fixture whose authorship is `SYSTEM_OWNER_EDITORIAL_FIXTURE` or `DEVELOPER_SESSION_EDITORIAL_TEMPLATE`. Cases are listed in a hash-locked catalog (D2_V1B manifest). |

**Conclusion: HOLD_CONTRACT for the existing review path.** Model-generated questions cannot enter `DemoEditorialReceipt v0.1`. Both ways in would break the frozen contracts:

- **Labelling the model text as an editorial fixture** would spoof provenance.
- **Adding it to the frozen case catalog** would change hash-locked D2-V1B inputs.

So the original protocol is not rewritten. A separately versioned adapter is added next to it.

## Decision

A new module, `authoring/` (outside `src/`), defines authoring-0.1. Nothing under `src/`, `viewer/`, `static/`, `tests/fixtures/` or `reports/evidence/` changes.

1. **Input.** Two user-supplied fictional records (`label`, `title` 2–120, `text` 40–1000). The system assigns `docId` `doc-a`/`doc-b`; neither the user nor the model chooses it. Declared demo rights: `DEMO_OWNED` for both fields; REVOKED by user action.
2. **GeneratorProvider** (`authoring/provider.ts`).
    - The provider only returns a raw response. It never decides what is grounded.
    - The only live provider is `OllamaProvider`, a local Ollama server on the loopback interface. It has no credentials and accepts no other host.
    - `ScriptedProvider` (kind `TEST_SCRIPT`) exists for tests and is never presented as AI.
3. **GeneratedDraftV1** (`authoring/contract.ts`). It records:
    - provider kind, name, model and model digest;
    - prompt version and prompt hash;
    - source-set hash, request options and raw-response hash;
    - token usage and time;
    - grounded questions, rejected items, source warnings, and the status (NEEDS_REVIEW or HOLD).
4. **Deterministic grounding** (`authoring/grounding.ts`).
    - Every quote must be an exact, unique substring of the named record's title or text. There is no normalization.
    - Near misses are rejected with a code: `QUOTE_MUTATED` (differs only after NFKC, case or whitespace folding), `WRONG_SOURCE_REFERENCE`, `AMBIGUOUS_QUOTE`, `QUOTE_FABRICATED`, too short, untrimmed, invisible or ill-formed characters.
    - Instruction-like sentences inside a record are flagged and cannot be quoted (`QUOTE_IN_INSTRUCTION_SPAN`).
    - Generated wording is screened with the engine's own `unsafeTextReason`, `hasInvisibleChar` and `hasInternalId`, plus instruction markers (`INJECTION_SUSPECTED`).
    - RECORDED_VALUE options must point to a verified quote.
    - A draft with fewer than two grounded questions, or with evidence that does not cover both records, is HOLD and cannot be reviewed.
    - Quotes are `DIRECT_QUOTE` (presence only). Question and option wording is `MODEL_INTERPRETIVE`.
5. **Engine bridge** (`authoring/bridge.ts`). Builds a v0.2 snapshot, a visitor-output-0.1 register and two specs, then runs the genuine validateText → run → integrate → adaptVisitorOutput:
    - The **quote spec** contains title and exact-quote claims, an info-panel and a compare-cards Title row. B5.2 must return DEMO_PREVIEW.
    - The **draft spec** adds the model questions as research-task text. B5.2 holds it at NEEDS_REVIEW with UNREVIEWED_MODEL_TEXT. This is the check that the original policy still governs model wording.
6. **Review gate** (`authoring/session.ts`).
    - The draft stays NEEDS_REVIEW. The reviewer may edit wording, which is re-screened, but not evidence.
    - The explicit `DEMO_MARK_REVIEWED` creates AuthoringReceipt v0.1 per question. Each receipt binds: exact text, options, evidence, the whole-case snapshot, the rights register, the quote spec, the B5.2 output digest, the draft hash and `generator` (for example `LIVE_MODEL:gemma4:12b`). Flags: `demoOnly: true`, `authenticatedReviewer: false`, `publishable: false`, `historicalTruthVerified: false`.
    - The review prepares a fresh baseline and rights history, as D2-V1A does.
7. **Visitor.** Evidence choices are B5.2 `source-quote` blocks only, matched by binding (source, field, offsets, quote hash). Choices are neutral events.
8. **Invalidation.** Whole experience, as in D2-V1A:
    - Any edit, source byte or rights change voids both receipts.
    - A revocation hides the record's text, all draft wording and the visitor part.
    - A restore leaves the receipts stale (RIGHTS_RESTORED_PENDING_REVIEW) until a new review.
    - A generation that finishes after the records or rights changed is discarded (`STALE_GENERATION`).
9. **Server** (`authoring/server.ts`). 127.0.0.1 only. Exact Host and Origin, JSON content type, 64 KiB body limit and a random session token. CSP `default-src 'none'`. The browser draws the view with `textContent` only.

## Live provider authorization (to be confirmed by the user)

- AWS Bedrock was not used: there are no AWS credentials on the machine, and `AGENTS.md` lists AWS/Bedrock as not approved.
- The local Ollama installation (models already in `OLLAMA_MODELS`, server bound to 127.0.0.1) was used under the R2.2 instruction's local-model condition: no installation, no download, no cost and no network egress.
- Kiro's development-model entitlement was not used as an inference backend.
- The user should confirm that this local use is authorized.

## Limits

- Two records and two questions only.
- No authenticated reviewer. Fictional records only.
- The prompt-injection screen is pattern-based. Human review remains the gate for wording.
- Quality of the wording depends on the local model and is not verified.
