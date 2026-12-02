# ADR-0006 erratum 1: model provenance of the B5.1 challenge

Status: docs-only correction (2026-11-18), authorized by the user. It corrects [ADR-0006](ADR-0006-b5-1-integrity-patch.md) as committed in `101836551883aae0e5fc179100538de2e5beeacb`. No source, test, tool, fixture or evidence file changes. Tests were not re-run for this correction (`NOT_RUN_DOCS_ONLY`).

## What was wrong

The committed ADR-0006 said: "A fresh sub-agent session (`SAME_MODEL`, not independent human review) found no broken claim." The sub-agent did not stay on one model.

## What the local Kiro logs show

The logs were read without modification. They are the `reasoningModelId` field of each reasoning event in Kiro session `sess_<redacted in the release candidate>`. Effort is not recorded per event.

| Run | Log | Model | Reasoning events | Time (UTC) | Time (KST) |
|---|---|---|---|---|---|
| B5.1 challenge sub-agent | `sub-executions/<challenge sub-agent log; file ID withheld>.jsonl` | `claude-opus-5.5` | 8 | 2026-11-17 16:18:39–16:22:13 | 2026-11-18 01:18–01:22 |
| B5.1 challenge sub-agent | same file | `claude-opus-4.8` | 15 | 2026-11-17 16:28:05–16:44:46 | 2026-11-18 01:28–01:44 |
| B5 review sub-agent, for comparison | `sub-executions/<review sub-agent log; file ID withheld>.jsonl` | `claude-opus-5.5` | 67 of 67 | 2026-11-17 14:14–14:48 | 2026-11-17 23:14–23:48 |
| Main session, from Re:Collection D0 to this erratum | `messages.jsonl` | `claude-opus-5.5` | 210 of 210, counted at 2026-11-18 02:33 KST | from 2026-11-17 02:58 | from 2026-11-17 11:58 |

The same Kiro session ran earlier work on another project before Re:Collection began, between 2026-11-17 00:26 and 02:11 KST. Those entries show `auto` (81 events), `gpt-5.6-sol` (14), `claude-opus-4.8` (7) and `claude-opus-5.5` (1). Not every run in this session was Opus 5.5.

SHA-256 of the sub-agent logs at the time of this erratum:
- `6c783246…`: `715848d4e68e6aa941163499db0a8c2f2f6d2484126a271d4a8b294d747cbc2c`
- `57a064b5…`: `8830cf9004ce4887f5f11889fd3328baaeb14f4382aaee3becd68412e1639d5e`

## Status labels

- **`SUBAGENT_MIXED_MODEL`, `MODEL_POLICY_VIOLATION`.** The B5.1 challenge broke the "Claude Opus 5.5 / MAX only, no fallback" instruction. Its model was not pinned. Its findings F1–F4, and every probe file it wrote after 16:28 UTC, are partly `claude-opus-4.8` output. It is supporting evidence only.
- **`MAIN_SESSION_REVALIDATED`.** The main session re-ran the sub-agent's probes p01–p05 against the final B5.1 commit. Every claim held, and the 65-case differential between B5 and B5.1 showed 0 differences.
- **`B5_1_PATCH_PASS`.** This rests on main-session evidence only:
  - the tests were written first and failed on B5 (17 failures);
  - 194/194 passed twice and again after the commit;
  - the main-session replay above.

  It is not retroactive compliance for the sub-agent. Effort is `SESSION_CONFIG_ONLY`. There was no independent human QA.

## Audit pointers (local only, not in this repository)

- In the D1-BUILD report folder:
  - `B5_1_CHALLENGE_MIXED_MODEL/`, renamed in the B5.1 turn from `B5_1_SAME_MODEL_CHALLENGE`. Only its index label changed, and `MODEL_PROVENANCE.md` was added. It also holds `RERUN_ON_FINAL_PATCH.txt`.
  - `B5_1_ADR_0006_ERRATUM_PROPOSED.md`.
  - `D1_BUILD_CHECKPOINTS_PENDING_SYNC.tsv`, row `B5.1-erratum`.
- The original Kiro session logs listed above, preserved unchanged.

## Going forward

No sub-agents for work under the Opus 5.5-only policy, because their model cannot be pinned.
