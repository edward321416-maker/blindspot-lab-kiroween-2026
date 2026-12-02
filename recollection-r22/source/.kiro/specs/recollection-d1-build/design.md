# Re:Collection D1-BUILD — Design (frozen at B0)

Conventions: camelCase field names. Integer-only numbers. Every check listed here is deterministic. The validator configuration (allowlists, bounds, primitive registry, code tables) is a set of code constants and is never read from a spec or snapshot.

## 1. Documents and ownership

| Document | Author | D1-BUILD status |
|---|---|---|
| `SourceSnapshot` | Trusted harness or fixture builder. Never AI-authored | Synthetic fixtures only |
| `ExperienceSpec` v0.2 | AI or test author. Treated as untrusted input | Implemented (B1) |
| `ValidationResult` | Validator (system) | Implemented (B1–B2) |
| `RuntimeResult` | Runtime (system) | Implemented (B3) |
| `verification`, `curatorApproval`, `publication` | System only | Rejected if present in an input spec. No approval or publication behaviour is implemented |

ID patterns:

| ID | Pattern |
|---|---|
| spec | `^xs:[a-z0-9][a-z0-9._-]{2,63}$` |
| snapshot | `^snap:[a-z0-9][a-z0-9._-]{2,63}$` |
| source | `^src:[a-z0-9][a-z0-9._-]{2,63}$` |
| claim | `^clm:[a-z0-9][a-z0-9._-]{2,63}$` |
| node | `^n_[a-z0-9_]{1,31}$` |
| state | `^[a-z][a-z0-9_]{0,31}$` |

## 2. SourceSnapshot

The snapshot has the shape `{ snapshotVersion: "0.2", snapshotId, assets: SourceAsset[] (1–16) }`.

`SourceAsset` fields:

| Field | Rule |
|---|---|
| `id` | source ID pattern |
| `provider` | `SYNTHETIC_FIXTURE` (the only allowed value in D1-BUILD) |
| `canonicalUrl` | must start with `urn:recollection:synthetic:` |
| `rightsUri` | string |
| `license` | `CC0-1.0`, `PDM-1.0`, `NoC-US`, `RESTRICTED` or `UNKNOWN` |
| `mediaType` | `application/json` |
| `retrievedAt` | RFC 3339 UTC |
| `attribution` | 1–300 characters |
| `content` | object of string fields, 1–8 fields, each 1–1000 characters |
| `sha256` | `SHA-256(JCS(content))` |

License values in synthetic fixtures are test inputs. They are not license grants.

## 3. ExperienceSpec v0.2

The top level has exactly these keys: `schemaVersion: "0.2"`, `specId`, `claims`, `plan`, `graph`.

### claims (1–40)

Claim shape: `{ id, statement (1–400), claimKind, sourceId?, locator?, derivedFrom?, status: "PROPOSED" }`.

The locator shape is `{ field, start, end, quoteSha256 }`:
- `start` and `end` are UTF-16 code-unit offsets into `content[field]`, with `0 <= start < end <= length`.
- `quoteSha256` is SHA-256 over the UTF-8 bytes of `content[field].slice(start, end)`.

| claimKind | Requirements | Label |
|---|---|---|
| `HISTORICAL_FACT` | `sourceId` plus `locator` (R3.2). No `derivedFrom` | `Recorded fact` |
| `EDUCATIONAL_MODEL` | `sourceId`; `locator` optional. No `derivedFrom` | `Educational model (not a historical reconstruction)` |
| `INFERENCE` | `derivedFrom` with 1–8 existing claim IDs. No `sourceId` or `locator` | `Inference` |
| `UNKNOWN` | no `sourceId`, `locator` or `derivedFrom` | `Not established by the record` |

If a `sourceId` does not exist in the snapshot, the result is `INVALID_REFERENCE`, and the locator check for that claim is skipped.

### plan

| Field | Rule |
|---|---|
| `audience.ageBand` | `AGES_8_11`, `AGES_12_15`, `AGES_16_18` or `ADULT_GENERAL` |
| `audience.language` | `en` or `ko` |
| `learningObjective.statement` | 1–300 characters |
| `learningObjective.level` | `REMEMBER`, `UNDERSTAND`, `APPLY` or `ANALYZE` |
| `objects` | unique source IDs. `STANDARD` mode: 2–4. `UNIT_SMOKE` mode: exactly 1. Otherwise `OBJECT_COUNT_OUT_OF_RANGE` |
| `allowedPrimitives` | 1–4 unique registry types |
| `refusals` | 0–6 entries of `{ requestedCapability (1–200), reasonCode, missingClaimIds (0–8 existing claims), safeAlternative (1–200) }` |

`reasonCode` is one of `MISSING_EVIDENCE`, `RIGHTS_NOT_CLEARED`, `PRIMITIVE_NOT_ALLOWED`, `OUT_OF_SCOPE`.

### graph

Shape: `{ nodes (1–12): [{ id, type, params }], edges (0–12): [{ from: "<node>.<port>", to: "<node>.<port>" }], stateMachine: { states (2–16, unique), initial, terminal (1–4), transitions (1–32): [{ from, event, to }] } }`.

Rules:
- An event is either `user:start` or `<nodeId>.<eventName>`, where `eventName` is the event of that node's primitive.
- Node IDs are unique. Every state is reachable from `initial`, and at least one terminal state is reachable.
- Edges must connect existing ports of equal type. No D1-BUILD primitive has an input port, so any edge gives `GRAPH_INVALID`.
- Any graph-rule failure gives `GRAPH_INVALID`.
- Source IDs used as object parameters (the `compare-cards` sides) must be in `plan.objects`. Reference sources, such as a code table, may sit outside `plan.objects` but must exist in the snapshot.
- A node with an unknown type gets `PRIMITIVE_NOT_ALLOWED`, and its parameters are not validated.
- A non-integer number is reported once as `NON_INTEGER_NUMBER` and is not also bound-checked.

## 4. Primitives (preregistered contracts)

`UNSAFE_TEXT` applies to every AI-authored display string: claim statements, plan text fields, and primitive text parameters. Every primitive is a pure function with no I/O. Runtime errors produce no output and no event.

### info-panel@1

- **Parameters:** `heading` (1–80 characters) and `claimIds` (1–8 unique, existing).
- **Output:** `{ type: "info-panel", nodeId, heading, items: [{ claimId, claimKind, label, statement }] }`, with items in parameter order. Any claim kind is allowed.
- **Event:** `read`. Runtime input: none.

### compare-cards@1

- **Parameters:** `leftSourceId` and `rightSourceId`, which must differ and both be in `plan.objects`; and `rows` (1–6) of `{ label (1–40), leftClaimId | null, rightClaimId | null }`.
- **Cell rules:**

| Cell value | Cell status | Validation result |
|---|---|---|
| `null` | `NO_CLAIM` | allowed |
| `HISTORICAL_FACT` whose `sourceId` equals that side's source | `RECORDED` (text is the statement) | allowed |
| `UNKNOWN` claim | `UNKNOWN` (text is the statement) | allowed |
| `HISTORICAL_FACT` from another source | — | `CLAIM_SOURCE_MISMATCH` |
| `EDUCATIONAL_MODEL` or `INFERENCE` | — | `CLAIM_KIND_MISMATCH` |

- **Output:** `{ type: "compare-cards", nodeId, leftSourceId, rightSourceId, rows: [{ label, left: { status, claimId, text }, right: {...} }] }`. For a `NO_CLAIM` cell, `claimId` and `text` are `null`. No derived differences are computed.
- **Event:** `compared`. Runtime input: none.

### sequence-encoder@1

- **Parameters:** `tableId`, which must be `syn-signal-1@1` (registry only); `tableSourceId`, an existing asset; `modelClaimId`, an `EDUCATIONAL_MODEL` claim whose `sourceId` equals `tableSourceId`, otherwise `CLAIM_KIND_MISMATCH` or `CLAIM_SOURCE_MISMATCH`; and `maxInputLen` (1–32).
- **Runtime input:** `{ text }`. Checks run in this order:
  1. An empty string gives `EMPTY_INPUT`.
  2. Any code unit above 127 gives `UNSUPPORTED_SYMBOL`.
  3. ASCII letters are uppercased.
  4. A length above `maxInputLen` gives `INPUT_TOO_LONG`.
  5. Text not matching `^[A-H]+( [A-H]+)*$` gives `UNSUPPORTED_SYMBOL`.
- **Encoding:** letters map through the table and are joined with a single space. Words are joined with ` / `.
- **Table `syn-signal-1@1`** (invented, not a historical code): `A -*-`, `B *`, `C --`, `D *-*`, `E -`, `F **`, `G -**`, `H *--`.
- **Output:** `{ type: "sequence-encoder", nodeId, tableId, input (normalized), code, modelClaimId, label }`, where `label` is the `EDUCATIONAL_MODEL` label.
- **Event:** `encoded`.

### research-task@1

- **Parameters:** `questions` (1–6) of `{ text (1–160), unknownClaimId }`, where the claim must be of kind `UNKNOWN` (otherwise `CLAIM_KIND_MISMATCH`); and `suggestedEvidence` (0–6 strings, each 1–160).
- **Output:** `{ type: "research-task", nodeId, questions: [{ text, unknownClaimId, unknownStatement }], suggestedEvidence }`. It never produces answers.
- **Event:** `completed`. Runtime input: none.

## 5. Validator

`validate(spec, snapshot, { mode: "STANDARD" | "UNIT_SMOKE" })` returns:

```
{ verdict, codes (sorted, unique), specSha256 | null, snapshotSha256 | null,
  mode, publishable: false, publishBlockers (sorted) }
```

- `verdict` is one of `VALID`, `REJECTED`, `BLOCKED`, `NEEDS_MORE_EVIDENCE`. Precedence: `REJECTED` > `BLOCKED` > `NEEDS_MORE_EVIDENCE` > `VALID`. Every detected code is reported.
- Two checks short-circuit to `REJECTED` without further checks: snapshot integrity (checked first), and an unsupported `schemaVersion`.
- Referenced assets are the union of `plan.objects`, the `sourceId` of every claim, and the source-ID parameters of every node. The rights check (R3.4) applies to referenced assets only.
- `publishable` is always `false` in D1-BUILD.
- `publishBlockers` always contains `D1_BUILD_NO_PUBLISHER`. It also contains `SYNTHETIC_FIXTURE_NOT_PUBLISHABLE` when the snapshot contains any `SYNTHETIC_FIXTURE` asset, and `UNIT_SMOKE_MODE` in smoke mode. Blockers are computed even when the verdict is `REJECTED`.
- `mode` comes only from the trusted caller argument.

## 6. Runtime

`run(spec, snapshot, script, { mode, validation })` first requires `validation.verdict === "VALID"` and `validation.specSha256 === sha256(JCS(spec))`. Otherwise it fails with `RUNTIME_REFUSED_UNVALIDATED`.

A script is a list of actions, each either `{ event: "user:start" }` or `{ node, input? }`. More than 50 actions fail with `STEP_LIMIT` before any execution.

For each action, in order:
1. Compute the output or the node error.
2. Emit the event (no event on error).
3. Apply the first transition matching (current state, event), if any.
4. Record `{ index, node | null, event | null, output | null, error | null, fromState, toState }`.

The result is `{ specSha256, steps, stateTrace (initial state, then the state after each step), finalState, terminalReached, resultSha256 }`, where `resultSha256` is the SHA-256 of the JCS form of the steps.

The runtime uses no clock, randomness, network or filesystem.

## 7. Canonical JSON (integer-only JCS subset)

- Object keys are sorted by UTF-16 code units. Array order is kept. No whitespace is emitted.
- Strings are serialized as `JSON.stringify` does.
- Numbers must be safe integers. Integral literals such as `1.0` or `2e2` parse to integers and are accepted. `-0` serializes as `0`.
- `true`, `false` and `null` are allowed.
- The test vectors in `tests/fixtures/oracle/jcs-vectors.json` were generated by an independent Python implementation (`tools/oracle/build_oracle.py`).

## 8. Bounds

| Item | Limit |
|---|---|
| Canonical spec size | 65,536 bytes or less |
| Claims | 40 |
| Nodes | 12 |
| Edges | 12 |
| States | 16 |
| Transitions | 32 |
| Claim statement | 400 characters |
| Other strings | 300 characters unless stated otherwise |
| Script length | 50 actions |
