# ADR-0003: B2 semantic validator decisions

Status: accepted for D1-BUILD B2 (2026-11-17). The frozen B0 files are unchanged. All 29 frozen cases match verdict, codes, `publishable` and `publishBlockers` exactly.

1. **Pipeline.** The validator runs in this order and stops at the first failing step:
   1. Snapshot structure, size (256 KiB canonical) and per-asset content hash.
   2. The B1 text front end and structural contract.
   3. Semantics, which run only on a B1-valid spec.

   `validate` and `validateText` return a `ValidationResult` with a stable issue list (`code`, `severity`, `path`, optional `claimId`/`sourceId`). Snapshot paths are prefixed `#snapshot`.
2. **Status fields.** `syntaxValid`, `sourceBound`, `rightsCleared` and `historicallyVerified` are reported separately. `historicallyVerified` is always `false`: a resolving locator proves that a quote exists in trusted content, not that the statement is true or even relevant. A locator that resolves to an unrelated field still passes, and a test documents this. Relevance and truth stay with human review (D2/D1E).
3. **Codes added in B2** (the frozen oracle does not use them):

   | Code | Severity | Meaning |
   |---|---|---|
   | `MISSING_SOURCE` | `NEEDS_MORE_EVIDENCE` | a fact or educational model has no `sourceId` |
   | `UNSUPPORTED_INFERENCE` | `NEEDS_MORE_EVIDENCE` | an inference rests on an `UNKNOWN`, on a claim with insufficient evidence, or on an inference that does |
   | `INFERENCE_CYCLE` | `REJECTED` | inferences support each other in a circle |
   | `RIGHTS_CONTRADICTORY` | `BLOCKED` | the license and the rights URI disagree |
   | `RIGHTS_EVIDENCE_UNRECOGNIZED` | `BLOCKED` | the rights URI is not recognised evidence |

   An unknown claim propagates its uncertainty to any inference built on it.
4. **Rights.** The rights check applies per referenced asset. It needs both an allowlisted license (`CC0-1.0`, `PDM-1.0`) and matching evidence: the canonical Creative Commons URI for that license, or the synthetic test URI combined with provider `SYNTHETIC_FIXTURE`.
   - Text inside record content, such as a caption claiming CC0, never grants rights.
   - Metadata URLs are inert and never dereferenced; tests confirm zero `fetch` calls.
5. **UNSAFE_TEXT.** The check covers every AI-authored display string. Beyond R3.5 it rejects protocol-relative URLs, `vbscript:`, `file:`, `blob:`, percent-encoded and entity-encoded angle brackets, C0/C1 control characters, bidi overrides, and `../` traversal.
   - It is conservative: ordinary prose such as "Data: see file: report" is rejected. That false positive is accepted for D1-BUILD.
   - Snapshot content is trusted data and is not checked.
6. **Graph.** The graph checks reject:
   - duplicate node IDs or states;
   - unknown transition endpoints;
   - events that do not match the node's primitive event;
   - ambiguous transitions that share the same `(from, event)` pair;
   - unreachable states, and the absence of a reachable terminal state;
   - any edge, because no D1-BUILD primitive has an input port;
   - `compare-cards` with identical sides or a side outside `plan.objects`.

   Cycles are allowed, because the runtime bounds every run with `STEP_LIMIT` (design.md §6).
7. **B1 fix.** System-owned snapshot record content may use ordinary field names such as `publication` or `approval`; real catalogue records do. The privileged-name rule still applies to all AI-authored spec fields and to snapshot asset metadata.
8. **Report hash.** `reportSha256` is the SHA-256 of the canonical result without itself. It proves output integrity, not museum accuracy.
