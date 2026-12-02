# ADR-0001: B0 foundations

Status: accepted for D1-BUILD (2026-11-17).

1. **Stack:** Node 24 native TypeScript with erasable syntax only, and zero npm dependencies. No static type checking is available (`TYPECHECK_NOT_RUN`). Runtime validation does not replace type checking.
2. **Field names:** camelCase, matching the pinned D1-BUILD specification (`schemaVersion`, `curatorApproval`). The earlier D0 report used snake_case examples; those were proposals only.
3. **Hashing:** integer-only JCS subset (RFC 8785) with SHA-256. Test vectors come from an independent Python implementation, and include a UTF-16 key-ordering case where code-point ordering differs.
4. **Oracle independence:** the oracle predates implementation and uses a different runtime (Python), but has the same author. It is a regression oracle, not a blind or human oracle. That oracle belongs to D1E.
5. **Synthetic rights:** license values in fixtures are test inputs, not grants. Provider `SYNTHETIC_FIXTURE` is never publishable.
6. **Line endings:** `.gitattributes` forces LF so that the hash-locked files stay byte-stable on Windows, where `core.autocrlf=true` is set globally.
