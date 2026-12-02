# Re:Collection working policy (Kiro + human)

- Product candidate, **not selected**. Only D1-BUILD B0–B5 is approved. D1E, D2, AWS/Bedrock, external downloads, GitHub remote, push, deployment and LICENSE selection are **not approved**.
- Model: `claude-opus-5.5`, effort `max`, no Auto or fallback. Record what is actually observed; a saved session config is `SESSION_CONFIG_ONLY`.
- Credits: soft and hard limits from the user's `/usage` baseline (account-specific values withheld in the public candidate). Checkpoint with a fresh `/usage` reading after every stage. Stop at soft and report trade-offs; stop at hard.
- Node 24 native TypeScript (erasable syntax only: no `enum`, no `namespace`, no parameter properties, `.ts` import extensions, `import type`). Zero npm dependencies. Report `TYPECHECK_NOT_RUN`.
- Synthetic, self-authored data only. Never copy code from GhostWeb or BLINDSPOT, and never modify those repositories.
- Oracle files under `tests/fixtures/` and the frozen spec are hash-locked by `reports/evidence/B0_FROZEN_MANIFEST.json`. Never weaken or edit them to make tests pass; a change needs an ADR in `docs/decisions/`.
- Runtime code must never use `eval`, `new Function`, dynamic import, network or filesystem access, or execute AI-authored HTML/JS/URLs.
