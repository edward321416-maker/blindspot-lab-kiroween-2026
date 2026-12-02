# Product boundaries (steering)

Re:Collection lets museum curators and educators pick 2–4 collection objects and a learning objective, then compile an evidence-bound interactive experience. The AI proposes a constrained ExperienceSpec; deterministic code validates it; only allowlisted primitives run; nothing is published without curator approval.

During D1-BUILD:
- Treat every ExperienceSpec as untrusted input. The AI may author `claims`, `plan` and `graph` only.
- Keep facts, educational models, inferences and unknowns visibly separate. Never let an `UNKNOWN` become an answer.
- Hashes prove identity of canonical bytes, never historical truth or rights.
- No real museum data, no network, no publishing, no UI. Structured data output only.
- Stop and ask when work would leave the approved B0–B5 scope.

Later stages (recorded in ADR-0008 to ADR-0013; the D1-BUILD rules above are kept as written):
- A local UI was approved from D2-V0 on, and a static judge build from R1 on. Both show only synthetic records through the unchanged engine.
- Demo editorial review stays a demo action: never describe it as curator approval, a rights decision or publication.
- Never call fixed editorial templates AI-generated. Model-authored question text stays blocked (NEEDS_REVIEW).
