# ADR-0008: D2-V0 loopback-only local safe viewer

Status: accepted for D2-V0 (2026-11-18). The user approved D2-V0 only: a loopback-only browser viewer of the genuine B1→B5.2 output for the two fictional records, with additional stage credits. It is not a publisher. Parent: B5.2 `c02ac7c`. No B0–B5.2 source, test, oracle or evidence file changed. Main session only, no sub-agents.

## Decisions

1. **Boundary.**
   - Pure logic lives in `src/local-viewer/`:
     - `scenarios.ts` builds each scenario and runs the real chain: `validateText` (B1+B2), `run` (B3), `integrate` (B4), `adaptVisitorOutput` (B5.2).
     - `api.ts` parses requests, guards the B5.2 output and builds the response.
   - Both files have no I/O, clock or randomness, and a test scans them.
   - All I/O is in `tools/local-viewer/server.ts`. The runtime rule in `AGENTS.md` (no network or filesystem in runtime code) still holds for `src/`.
2. **Server.**
   - Node 24 `node:http`, bound to `127.0.0.1` on an ephemeral port. The bound address is checked after `listen`.
   - Routes: `GET /`, `GET /assets/{app.js,render.js,style.css}` (exact map, read once at startup), `GET /healthz`, `POST /api/preview`. Everything else is 404, and a wrong method on a known route is 405.
   - Every request needs the exact Host `127.0.0.1:<port>`, otherwise 421. A missing Host gets the same 421 (`requireHostHeader` is off for that reason).
   - `POST /api/preview` also needs:
     - Origin `http://127.0.0.1:<port>`, otherwise 403;
     - the per-process 256-bit token from the HTML meta tag in `X-ReCollection-CSRF`, otherwise 403;
     - `Content-Type: application/json`, otherwise 415;
     - a body of at most 1,024 bytes, otherwise 413;
     - exactly `{"scenarioId": <one of six>}`, parsed by the strict B1 text parser, otherwise 400.
   - No CORS headers. Preflight is 405.
   - Every response carries the frozen default-deny CSP, `Cache-Control: no-store`, `nosniff`, `no-referrer`, `DENY`, COOP and CORP. There are no cookies.
   - The trusted inputs (`viewer/scenarios.json` and the four B5.2 fixtures) are hash-checked against the frozen D2-V0 manifest at startup. Any mismatch stops the server.
3. **Six scenarios** (`viewer/scenarios.json`): `BASELINE_QUOTE`, `WITH_UNREVIEWED_QUESTIONS`, `DIRECT_FIELD_CHANGE` (ARC-02 `serviceStatus`, which is cited), `UNREFERENCED_FIELD_CHANGE` (ARC-02 `notes`, which no locator cites), `REVOKE_RIGHTS`, `RESTORE_RIGHTS`. Each source change states its before value and the recomputed asset hash, and the runner verifies both. Every request re-runs the chain; nothing is cached or hand-made.
4. **Guard before the browser.** `guardOutput` recomputes the B5.2 `outputDigest` and re-checks:
   - versions and flags;
   - the snapshot, register and spec hashes against the exact state that was run;
   - issue codes;
   - every block: shape, system copy, register labels, and that each quote is the exact snapshot slice with its hash.

   B4/B5 cross-stage hash mismatches are also failures. Any failure turns the response into BLOCKED with `VIEWER_GUARD_FAILED` and no blocks. The response never contains model-written text. It carries only guarded blocks, codes, pending sink paths, intake values whose rights are currently owned demo rights, and hashes, and it has its own `responseDigest`.
5. **Client.** `viewer/render.js` uses only `createElement`, `textContent`, `appendChild`/`replaceChildren` and fixed `setAttribute` names.
   - A response is fully validated before any node is built: exact keys, enums, flags, allowlisted block kinds and display keys, and safe strings with no markup, controls, invisible formatting, URLs or encodings. Its `responseDigest` is then recomputed with WebCrypto.
   - Selecting a scenario clears every dynamic region synchronously, shows a loading state, aborts the previous request and ignores any response that is not the latest (monotonic sequence).
   - Held states show fixed Korean copy and issue codes, with zero B5.2 blocks.
   - No storage, no service worker, no inline script, handler or style.
6. **Screens.** Source intake, curator review queue, visitor preview and evidence change, with a status live region (`role=status`, `aria-live=polite`).
   - There is no approval control and no reviewer identity.
   - Quotes carry "원문 인용 존재 · 주장 참 여부는 미검증". B5.2's English strings are shown as they are; nothing is translated.
   - The evidence screen shows before/after digests and the trust-state timeline, never the changed values.
7. **Browser QA.**
   - `tools/local-viewer/browser-qa.ts` drives the installed Edge in headless mode over the Chrome DevTools Protocol, using only Node 24 built-ins (`child_process`, `fetch`, `WebSocket`). No package is installed.
   - The browser gets a throwaway profile, a dead proxy for every non-loopback host and a resolver that only knows `127.0.0.1`.
   - Tampering checks rewrite responses in the browser's network layer (`Fetch` domain). Out-of-order and pending checks hold requests there.
   - Screenshots stay outside the repository; their SHA-256 values are in `reports/evidence/D2_V0_BROWSER_QA.json`.

## Tests first and results

- **Freeze.** `tests/fixtures/d2_v0/D2_V0_CASES.json` (24 cases T01–T06, S01–S06, L01–L06, U01–U06, with B5.2 values observed from the actual code) and `viewer/scenarios.json` were hash-locked in `reports/evidence/D2_V0_CASES_FROZEN_MANIFEST.json` before any viewer code existed. The manifest also lists the four B5.2 fixtures and the B5.2 manifest.
- **Node layer.** 22 tests in `tests/d2_v0/` cover the node part of T01–T06, S01–S06 and L01–L06.
- **Mutation check.** The first run of the D2-V0 mutation check killed 11 of 12. The stale-response guard survived, because the fake fetch rejected aborted requests. The L01 test now also uses late responses that arrive after `abort()`, including an invalid one, and the second run killed 12 of 12.
- **Browser layer.** It recorded 20 cases (T01–T06, S02–S05, L01–L04, U01–U06) on Edge 157. The first run passed 20/20, but its screenshots showed a squeezed legend column at 1280 px. The legend now uses one column, and the second run passed 20/20. S01, S06, L05 and L06 are node-layer only.

## Limitations and residual risks

- This is a local developer viewer, not a product. There is no real reviewer, so the two-question experience can never be shown.
- The browser checks are measured checks, not a WCAG certification. Contrast is measured for information only.
- Browser-internal traffic outside the page is contained by flags, not measured.
- The CSRF token is per process and readable by any same-origin script, and there is none other.
- A same-machine process can still reach a loopback port. The Host, Origin and token checks reduce, not remove, local-process risk.
- `TYPECHECK_NOT_RUN`.

## Still on hold

Public hosting, login, approval, publishing, real museum data or media, D2-V1, D1E, AWS and GitHub push.
