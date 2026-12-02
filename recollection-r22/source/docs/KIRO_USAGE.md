# How Re:Collection was built with Kiro

Only what actually happened is listed. Credit usage was not observed and is not reported.

## Tools used

| Kiro feature | Used | Where to see it |
|---|---|---|
| Kiro CLI | Yes, for every stage (B0 to R2) | `docs/decisions/` ADR-0001 to ADR-0013 |
| Spec-driven development | Yes. `requirements.md`, `design.md` and `tasks.md` in `.kiro/specs/recollection-d1-build/`. Requirements and design were frozen at B0 and hash-locked | `reports/evidence/B0_FROZEN_MANIFEST.json` |
| Steering | Yes: `.kiro/steering/product-boundaries.md`. It is written for the first build stage, with a dated note for later stages | file |
| Sub-agents | Once, for the B5 review. The record shows a mixed model; it was corrected in an erratum | `docs/decisions/ADR-0006-erratum-1-challenge-model-provenance.md` |
| Agent hooks | No | — |
| MCP servers | No use recorded for this project | — |
| Custom agents, Kiro Crew, powers | No | — |
| Property-based testing | No | — |

## How the work was organised

1. **Spec first.** The B0 stage froze the requirements and design, synthetic fixtures and an independent Python oracle. All of these came before any engine code.
2. **Cases frozen before code.**
   - Each later stage (B5.2, D2-V0, D2-V1A, D2-V1B) wrote its acceptance cases first and hash-locked them in a manifest under `reports/evidence/`.
   - A RED run was recorded before each implementation.
   - Tests may not edit those files. A change needs a new ADR.
3. **One ADR per stage.** Each ADR records the decisions, the tests that came first, the results, including real failures, and the open limits.
4. **Real-browser checks.** QA tools drive the installed Microsoft Edge over the DevTools protocol with Node built-ins only. They check every DOM, attribute, form value, title and accessibility-tree sink after a rights withdrawal, plus stale answers, several tabs and narrow widths.

## Where Kiro's output was wrong and was caught

- **D2-V1A:** the first browser QA run failed. A static button label still showed a field value while rights were withdrawn. The label was fixed and the check was kept (ADR-0009).
- **B5.1:** the record first called the review sub-agent "same model". Its logs showed a mixed model, and an erratum corrected the record (ADR-0006 erratum).
- **R1:**
  - The first static-build browser run failed 4 checks, two of them selector errors.
  - A full attribute scan exposed frozen protocol identifiers that contain ARC value words. They are reported as a known finding, not hidden.
- **Isolation check:** the first version passed without proving that a tab was really hidden. After the check was tightened it failed twice, and it now measures hidden → visible.

## Timeline

14 commits from 2026-11-17 to 2026-11-19 (B0 to D2-V1B), followed by the private R1 and R2 stages. The release-candidate repository starts without the original history. Whether to publish the original history as evidence of the build dates is still undecided.

R2.1 (RC2, Kiro CLI) reviewed the running app in Edge and applied small fixes: guide list numbering, README formatting, the project name and a split between public source and internal QA records. The engine, the contracts and the hash-locked files did not change.

R2.2 authoring (Kiro CLI) added a separate authoring path (ADR-0015). At runtime the questions are written by a local model (Ollama, gemma4:12b) on the user's machine. Kiro's own model wrote the code, not the questions.
