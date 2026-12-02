# Provenance (local only; this repository has no remote)

## Authorization

- 2026-11-17, Kiro session `sess_<redacted in the release candidate>`: the user approved **D1-BUILD B0–B5 only**. The approval covers:
  - a new isolated local workspace and a Git repository without a remote;
  - Node 24 with zero initial npm packages;
  - ExperienceSpec v0.2 and four primitives;
  - synthetic data only;
  - Claude Opus 5.5 / MAX, no automatic model switching;
  - soft and hard credit limits (account-specific values withheld in the public candidate).

  The user acknowledged that the original Master Audit cannot be byte-verified on this machine and accepted the pinned GitHub D1-BUILD reduced specification as the development basis. D1E, D2, AWS, external downloads, a GitHub remote and deployment are not approved.
- The first approval message had a placeholder instead of a `/usage` value. B0 stopped read-only at that point.
- The resume prompt then supplied a user-observed `/usage` reading, taken around 15:02 KST. The account-specific numbers are kept in the Kiro chat report, not in this repository.

## Model evidence at B0 (2026-11-17 ~15:16 KST)

| Source | Value | Strength |
|---|---|---|
| Kiro client session context | current model `claude-opus-5.5` | Live per-turn statement from the client |
| `session.json` | `modelId: claude-opus-5.5`, `effortLevel: max` | `SESSION_CONFIG_ONLY` |
| `~/.kiro/settings/cli.json` | `chat.modelDefaults.claude-opus-5.5.output_config.effort = max`; no fallback key | Saved configuration |
| `/model` screen | not observable by the agent | — |

## Specification sources (GitHub, read-only)

Repository: `edward321416-maker/blindspot-lab-kiroween-2026`. Branch: `handoff/recollection-d01-readonly-20261117`. Commit: `8f13a4289140383067c13c7157bfba1b1a81da83`.

| Path under `docs/handoffs/recollection-d01/` | Git blob SHA-1 |
|---|---|
| `12_WORKFLOWS/KIRO_D1_BUILD_B0_RESUME_CONDITIONAL_20261117.md` | `c7637cedbf8dba0efc9d57fe7e8e24708fadf2e3` |
| `08_PLANS/D1_BUILD_BOUNDED_SPEC_APPROVAL_PENDING_20261117.md` | `526e25c7e838ec28b9d714e7d310f991bca9ed88` |
| `10_DECISIONS/D1_BUILD_PREFLIGHT_REVIEW_AND_APPROVAL_TEMPLATE_20261117.md` | `cadb465444fa78f6451f5e0858d1caa59e154266` |
| `01_START_HERE/ReCollection_DevChat_Handoff_Phase0_ReadOnly_20261117.md` (text transcription, not original bytes) | `6398902fef6501df592fa01e5ba8e66ebd0548af` |

## Known gaps

- The original handoff ZIP, the Master Audit PDF (9 pages), the comparison PDF and the reproducibility packet are not available on this machine. Their SHA-256 values exist only as a ChatGPT-environment record.
- ExperienceSpec v0.1 bytes are unavailable: `BACKWARD_COMPAT_UNKNOWN`. Only `0.2` is accepted.
- All data is synthetic. Nothing here says anything about real museum records, rights review, browsers or learners.
- The oracle was written by the same model that will implement the code, before any implementation. That makes it a regression oracle, not an independent one.

## Reuse

No code was copied from GhostWeb (a separate local project; path redacted in the release candidate) or BLINDSPOT. Concepts only, as recorded in the D0 report: hash the exact bytes, freeze the oracle before implementation, fail closed.
