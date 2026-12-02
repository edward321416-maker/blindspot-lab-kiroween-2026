# 01 — Source inventory (R2.2 independent review)

Review directory: `<local>\Projects\R22_INDEPENDENT_REVIEW_20261123T063836Z` (new, unique; nothing pre-existing overwritten)
Review start: 2026-11-23 06:38:36Z (15:38 KST). Packet: GitHub `edward321416-maker/blindspot-lab-kiroween-2026`, branch `audit/recollection-r22-independent-review-20261123` @ `ab71e1a`, cloned read-only to `<local>\ReCollection_R22_REVIEW_20261123` (no edits, no push).

## Sources

| Item | Path | Identity | State |
|---|---|---|---|
| Original frozen product | `<local>\Projects\recollection-kiroween-2026` | HEAD `f5e52d42fb28d9d2b8bdb8b9f02cec477e9d9f17`, tree `2947e36c…`, branch `main`, no remote | clean (0 porcelain lines) before and after |
| R2.2 authoring folder | `<local>\Projects\RC_R22_authoring` | not a git repo; `SHA256_MANIFEST.txt` 65/65 entries verified | 1,100 files hashed before/after review: **0 differences** (`evidence/PRE_…` vs `POST_original_R22_tree.sha256`) |
| R2.2 repo | `…\RC_R22_authoring\repo` | HEAD `d36cf13010d49da41eb47d7e676ffe475b7b5cc5` ("R2.2 authoring MVP … ADR-0015"), parent RC2 `05aeffe`, no remote | clean before and after |
| RC2 baseline source | `…\RC_R22_authoring\work\baseRC2\recollection-1.0.0-rc.2` | copied to disposable `work\RC2_copy` | original not touched |

All tests and live runs executed from disposable copies under `work\` (`R22_copy`, `RC2_copy`, `ORIG_copy` = local clone of f5e52d4).

## Frozen-contract integrity

- `reports/evidence/B0_FROZEN_MANIFEST.json`: 9/9 frozen files (D1 requirements/design, oracle builder, snapshot, two specs, 3 oracle vectors) hash-match in **both** the original and R2.2 repo.
- Per-file comparison of tracked files, f5e52d4 → d36cf13: 137 vs 158 files; 119 identical; **0 changes under `src/`** (B1–B5.2 engine byte-identical); 0 changes to `tests/fixtures/` except the added `tests/fixtures/authoring/unseen-sets-v1.json`.
- 10 changed tracked files: `.gitignore`, `.kiro/specs/…/tasks.md`, `.kiro/steering/product-boundaries.md`, `AGENTS.md`, `package.json`, `README.md`, `docs/provenance.md`, ADR-0002 and ADR-0006-erratum-1 (diffs read: redaction of credit values / session IDs only), `tools/local-viewer/browser-qa.ts` (EBUSY retry when reading DevToolsActivePort; no assertion change).
- 8 removed files are prior evidence/QA reports (`reports/evidence/B1_…`, `B2_…`, `B4_TEST_RUNS`, `B5_1_TEST_RUNS`, `B5_QA_EVIDENCE`, `D2_V0/V1A_BROWSER_QA`, `reports/qa/B5_TECH_QA_REPORT.md`), not code or oracles.
- Added: `authoring/` (10 files, ~1,280 lines), `tests/authoring/authoring.test.ts` (12 tests), `tests/static/static-build.test.ts`, `docs/decisions/ADR-0015-r2-2-authoring-adapter.md`, `tools/authoring/{e2e-qa,live-eval}.ts`, `static/`.

## Scripts read as text before execution

`START_REVIEW.ps1` (857466…), `STOP_REVIEW.ps1` (1eaf71…), `tools/review-server.mjs` (952184…), `tools/run-suite.ps1` (921ce5…), `tools/build_pdf.py`, `repo/package.json`, `repo/AGENTS.md`, `repo/authoring/server.ts`, `tools/authoring/e2e-qa.ts` header, `tools/static-build/{static,isolation}-qa.ts` headers. Findings: all servers `listen(…, "127.0.0.1")`; START never pulls a model; Ollama started only if absent; STOP kills only node processes whose command line contains this folder's server paths (+ `-StopOllama`). No `requirements.txt`/`docker-compose.yml` present. `rg` is not installed; bounded `Select-String` was used instead.

## Environment (observed)

| Component | Version / identity |
|---|---|
| OS | Windows (PowerShell 7), GPU NVIDIA RTX 2060 12 GB |
| Node | v24.14.0 (prior report recorded v24.22.3: **different**) |
| Python | 3.14.0, python-markdown 3.11.2 |
| Edge | 158.0.4370.33 (headless, throwaway profiles) |
| Ollama | 0.40.16, `ollama.exe` pid observed, listener **127.0.0.1:11434 only**; `OLLAMA_HOST` unset (process/user/machine) |
| Product model | `gemma4:12b`, digest `6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b`, Q4_K_M, 11.9B; matches the prior run log. No pull/download performed. Other local models present but not used. |
| Authoring server | 127.0.0.1:8790 (node), RC2 static 127.0.0.1:8791 (node); no other listeners on these ports |
| npm dependencies | zero (package.json has no dependencies) |

## Kiro development model usage

The packet's Section 7 requests "Claude Opus 5.5 / MAX only, no Auto fallback". This review session ran with Kiro model setting **Auto (server-selected)**; the concrete model is **UNKNOWN** to the reviewer. This deviation is recorded here, not hidden. Credit/usage: **UNMEASURED** (no `/usage` reading available inside the session). The product generator (gemma4:12b) is separate from the Kiro development model.

## Tooling written for this review (not product code)

`evidence/probe.ts`, `evidence/g1-driver.ts`, `evidence/hold-leak.ts`. They import the unmodified product modules from the disposable copy and write only into the review directory.
