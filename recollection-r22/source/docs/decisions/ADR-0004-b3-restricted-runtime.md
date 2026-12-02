# ADR-0004: B3 restricted runtime decisions

Status: accepted for D1-BUILD B3 (2026-11-17). The frozen B0 files and the B1/B2 APIs are unchanged. All six frozen runtime cases R01–R06 match.

## Decisions

1. **Validate before execute.** `run(spec, snapshot, script, { mode, validation })` takes one canonical, single-read copy of each input.
   - It re-runs the B1/B2 `validate()` on that copy. It executes only if the fresh verdict is `VALID` and the caller's report is byte-identical in canonical form.
   - The canonical single-read copy defeats getters that return different data on each read.
   - Caller flags such as `validated: true`, copied report hashes, detached or stale reports, and reports for a different mode or snapshot are all refused with `RUNTIME_REFUSED_UNVALIDATED`.
   - B2 verdicts (`BLOCKED`, `NEEDS_MORE_EVIDENCE`) are carried in `errorDetail` and never remapped to a run.
2. **Check order.** Script type, then `STEP_LIMIT` (more than 50 actions, checked before any validation work), then validation, then the script grammar.

   | Rule | Refusal |
   |---|---|
   | Only `user:start` may appear as an event | `SCRIPT_UNAUTHORIZED_EVENT` |
   | Actions are `{ event }` or `{ node, input? }` with no extra fields | `SCRIPT_INVALID` |
   | Only `sequence-encoder` takes `{ text }`, at most 1,000 characters | `SCRIPT_INVALID` |
   | The node must exist in the spec | `SCRIPT_INVALID` |

   A refused script executes nothing.
3. **Bounds.** At most 50 executed steps; exactly 50 is tested on a self-loop. The cumulative canonical trace is capped at 256 KiB (`OUTPUT_LIMIT`, returning the partial trace up to that point). Recursion is bounded by the B1 depth limit, and there are no loops over untrusted lengths beyond the 50 steps.
4. **Primitives.** Only the four preregistered primitives exist, with the design.md §4 semantics.
   - Labels describe evidence status, not truth. `historicallyVerified` and `publishable` are always `false`.
   - `research-task` returns questions and suggested evidence only. It never produces answers, correctness or feedback; the frozen contract has no choice or feedback primitive.
   - Visitor text is never echoed after an encoder failure.
5. **Determinism.** No clock, randomness, network, filesystem or dynamic code. A source scan in the tests enforces this. `resultSha256 = SHA-256(JCS(steps))` (design.md §6) proves trace identity only.
6. **Known limitation preserved.** `P2_OVERBLOCKING`: B2 rejects ordinary prose such as "Data: …". The runtime does not bypass B2, and a test records this behaviour. The fix belongs in a scoped B2 patch with security regression tests.

## Research alignment (gaps only; nothing in this repository was changed for them)

| Research item | Status in code | Gap |
|---|---|---|
| ARCHIVE DETECTIVE with 3–8 objects | Contract is 2–4 objects (STANDARD) or 1 (UNIT_SMOKE, harness only) | L2 contract change candidate. Needs a user decision, a versioned contract, a new oracle, and performance bounds. Also, `compare-cards` is strictly pairwise; a 3–8 object investigation needs an N-way or chained comparison primitive |
| source → claim → choice → feedback | No choice or feedback primitive exists. The runtime abstains from feedback entirely | Abstention is by omission, not proof. A future choice/feedback primitive must state its full dependency set and fall back to `NEEDS_MORE_EVIDENCE` when any dependency is weak (research 3.7) |
| Indirect dependency closure (3.7) | B2 checks direct references and inference support only | No proof that a branch or feedback depends only on validated claims. This is a research question, not a B3 pass criterion |
| Selective revalidation (3.6) | Not implemented. Every run re-validates in full | Conservative "full rebuild" behaviour; no selective-invalidation claim is made |
| Research holdouts (3.2F) | None imported. Synthetic fixtures only | Must stay sealed from this repository |
