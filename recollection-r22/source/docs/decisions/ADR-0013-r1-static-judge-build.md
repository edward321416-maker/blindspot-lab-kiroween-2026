# ADR-0013: R1 static judge build

Status: **used for the private release candidate RC1 (R2, 2026-11-19); public release not authorized.** RC2 (R2.1) changed only the judge guide list markup and documents. Originally a draft for review, not accepted, not published. Written in a private staging copy of `f5e52d4` for the R0/R1 local prepublication feasibility check. The user approved planning only: a separate clean product repository, Apache-2.0 as the first licence to review, and a test of a judge-isolated static browser build. Public repository creation, publication, licence application, hosting, paid services and submission are **not** authorized.

## Context

Judges need a working URL during the judging period. The local server binds 127.0.0.1 only and keeps one shared state per process (ADR-0008 to ADR-0012), so it cannot be exposed. The engine in `src/` is pure: its only Node dependencies are one `createHash("sha256")` call (`src/contract/jcs.ts`) and `Buffer.byteLength(text, "utf8")` as a size bound.

## Decision (proposed)

1. **Build, do not fork.** `tools/static-build/build.ts` passes every `src/**/*.ts` file through Node's own `module.stripTypeScriptTypes` (strip mode) and rewrites only import specifiers. The test `R1 S03` proves that reversing the specifier rewrite gives exactly the stripped source. The unchanged `viewer/demo-render.js` and `viewer/render.js` are copied.
2. **Two platform stand-ins, nothing else.**
   - `static/node-crypto.js` is a synchronous SHA-256 that refuses any other algorithm, input or format. `R1 S01` checks it against `node:crypto`.
   - `static/node-shims.js` is a frozen `Buffer` with `byteLength(…, "utf8")` only, installed only when no Buffer exists. `R1 S02` checks it against Node.
3. **In-page host instead of the server** (`static/static-host.js`):
   - It reads the same trusted files, checks each against the same frozen manifests before decoding, and applies the same catalog shape check.
   - It then calls the unchanged `loadDemoTrusted`, `caseProblems`, `sessionAction`, `sessionView`, `sessionHeld`, `parsePreviewRequest`, `runScenario` and `buildPreviewResponse`.
   - `R1 S05` compares its answers with the real loopback server over 28 demo requests and 84 preview requests, for both cases and including refusals. Every status and body is identical apart from the state version and the digest over it.
4. **One session per tab.**
   - Every judge, tab and browser context has its own state. Nothing is stored, and a reload starts over.
   - The D2-V0 preview becomes a fifth screen of the same page, so the rights hold still covers it.
5. **What does not carry over.** HTTP-only guards have no endpoint to guard: exact Host, Origin, CSRF, CORS, body cap on the wire, and `no-store`/`nosniff`/frame headers. Without a shared server, the B09 event stream, the 16-stream cap and cross-tab invalidation are not needed. The CSP is set by `<meta>`; `frame-ancestors` cannot be set that way.

## Judge isolation evidence

`tools/static-build/isolation-qa.ts` runs two separate Edge processes with separate new profiles. It checks that state never crosses between them, and covers reload (a new session), background and freeze/resume, offline use and unreachable data, invalid data and requests, all output sinks after a revocation for both cases, delayed answers and the shared rendering contract.

## Consequences

- The security decisions stay in the engine (`src/`). The host adds no new decision. It does duplicate about 40 lines of the server's loader, guarded by `R1 S04`/`S05`.
- If this build is used, the video and runbook must say "state lives in your tab; reload resets".
- The stand-ins are new code that runs in judges' browsers: they need review before any release.
- Publication still needs separate approval.
