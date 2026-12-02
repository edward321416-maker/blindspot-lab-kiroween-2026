# ADR-0002: B1 contract decisions

Status: accepted for D1-BUILD B1 (2026-11-17). The frozen files listed in `B0_FROZEN_MANIFEST.json` are unchanged.

1. **Checkpoint cadence.** The user explicitly directed Kiro to continue without per-stage `/model` and `/usage` screen requests. This supersedes the per-stage checkpoint cadence of `requirements.md` R7, but not its other stop conditions.
   - Model evidence is `SESSION_CONFIG_ONLY`.
   - Bonus-pool usage after the recorded baseline (value withheld in the public candidate) is `BONUS_USAGE_UNOBSERVED`, so cost-cap enforcement is uncertain.
   - The fixed soft and hard ceilings (values withheld in the public candidate) still apply.
2. **Privileged names.** The B1 packet calls the code `PRIVILEGED_FIELD_FORBIDDEN`; the frozen oracle uses `PRIVILEGED_FIELD`. The frozen name is kept.
   - The rejected set is `verification`, `curatorApproval`, `approval`, `publication`, `publishStatus`, `publishable`, `publishBlockers`, and the system hashes `specSha256`, `snapshotSha256`, `buildSha256`, `resultSha256`.
   - These names are rejected at any depth, including inside subtrees that are themselves unknown. This extends R2.2, which named only three top-level fields.
3. **Codes added in B1.** These are not used by the frozen oracle:
   - `SCHEMA_INVALID`: missing required field, wrong type, bad ID pattern, or duplicate ID.
   - `INVALID_JSON`: malformed JSON text.
   - `DUPLICATE_KEY`: the same key twice in one object of the input text.
   - `INVALID_STRING` is the R2.4 code for lone surrogates.
4. **Text front end.** `JSON.parse` keeps the last duplicate key and rounds number literals to the nearest double. Two parsers of the same bytes could therefore disagree, and a literal such as `12.0000000000000001` would turn into the integer `12`. `validateSpecText` rejects duplicate keys and non-integral number literals before parsing. It also caps input at 256 KiB and nesting at 32.
5. **Unknown-type nodes.** A node with an unknown type gets `PRIMITIVE_NOT_ALLOWED`, and its parameters are not validated (design.md §3). A node type that is registered but missing from `plan.allowedPrimitives` also gets `PRIMITIVE_NOT_ALLOWED` (R4.1). That cross-field check sits in B1 because the oracle case V29 is a structural decision.
6. **Prototype safety.** Field lookups use `Object.hasOwn`, and the canonicalizer accepts only plain or null-prototype objects. Record content keys and locator field names that collide with `Object.prototype` members are `SCHEMA_INVALID`. `__proto__` arriving through untrusted text is an ordinary own key, so it is reported as `UNKNOWN_FIELD`.
7. **Deferred to B2.** Snapshot content hashes, locator quotes, references, rights, `UNSAFE_TEXT`, graph reachability and port typing, and the cross-claim checks (`CLAIM_KIND_MISMATCH`, `CLAIM_SOURCE_MISMATCH`). The B1 oracle tests require exactly the B1 subset of each case's expected codes, so a case decided in B2 must pass the B1 contract cleanly.
