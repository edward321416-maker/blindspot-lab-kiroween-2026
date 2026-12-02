# ADR-0011: DEV1 B09, server-sent invalidation for open pages

Status: accepted for DEV1 B09 (2026-11-19), local only. Parent: patch A `e2abfa6` (ADR-0010). It resolves the first limit of ADR-0010: a change made outside the browser profile stayed on a visible, focused page. Not in scope: patch B (F3), F6, F7, M15 and D2-V1B. The handoff file named in the request was not found, so the request text is the acceptance basis.

## Context

Reproduced on `e2abfa6` in real headless Edge 157. An independent HTTP client revoked the ARC-02 rights while `/demo` and `/` were open, visible and focused in two windows, with no focus, visibility or resume event. The server withheld everything at once:

- `GET /` answered 409 with the withheld page;
- `POST /api/preview` answered 409 `RIGHTS_WITHHELD`;
- `/api/demo` answered BLOCKED with no question or quote block.

Both pages still showed the revoked quotes and questions for the whole 3-second watch in every cycle. No route could tell an open page that the state had changed (`GET /api/events` was 404).

## Decisions

1. **One additive route, `GET /api/events` (server-sent events).** It uses `node:http` only: no dependency, no timer, no polling. When a stream opens it sends `retry: 1000` and the current `{kind: "recollection-demo-state", stateVersion}`. After every change of the in-memory demo state it sends the new version; `POST /api/demo` is the only place that changes it. A message carries no content, no token, no decision and no reason code.
2. **The same request rules as the other routes, adapted to EventSource.**
   - Loopback socket and exact Host, as before. GET only.
   - EventSource cannot send the CSRF header, and the stream carries only a version number, so it takes no token. Instead, an `Origin` header, if present, must be this origin; `Sec-Fetch-Site`, if present, must be `same-origin`; `Accept` must include `text/event-stream`.
   - Same CSP, `no-store`, `nosniff` and same-origin CORP. No CORS header, no cookie.
   - At most 16 streams; the 17th gets 503. Malformed paths and tab ids get 404.
3. **A tab is not told about its own change.** A `/demo` tab picks a random 128-bit id, opens `/api/events?tab=<id>` and sends the id in `X-ReCollection-Tab` with its POSTs. The server skips that tab's stream for that tab's own change; the tab learns the change from its own answer. A missing or malformed id excludes nobody. The id is not a credential and decides nothing. It only avoids an echo that would clear the acting tab and could repaint the screen after an answer the tab rejected.
4. **The server stays authoritative; a message is only an invalidation signal.**
   - On a newer version, a page clears its questions and quotes synchronously and asks again through the CSRF-checked API.
   - Only a validated answer that is not older than the newest known version is painted (the patch A fence).
   - An older version (another server run) clears the page and asks again.
   - A message never fills a page. While rights are held, any message leaves it empty.
5. **Gaps, disconnects and reconnections fail closed.**
   - When the stream breaks, a visible page clears at once, shows `OFFLINE`, sends nothing and paints no late answer.
   - The first message after the reconnection makes it ask again. Nothing comes back from memory.
   - An unreadable message closes the stream for good: `OFFLINE` until the page is loaded again.
   - On `/`, the first message loads the page, so nothing is shown before the stream is open.
6. **Hidden pages.** A hidden page that shows something keeps the signal. When it becomes visible it hands the signal over first and clears synchronously in the `visibilitychange` or `focus` handler, before any request. This avoids background requests and keeps the patch A measurements valid. Same-browser changes still clear hidden tabs at once over the patch A channel. A tab does not relay over that channel a version it already received on its own stream.
7. **Kept from patch A:** the rights hold on every route, the BroadcastChannel announcements, foreground revalidation, the stale-answer fence and the fail-closed paths.

## Alternatives considered

- **Polling:** rejected in ADR-0010 and again here.
- **A long-poll action on `/api/demo`:** it would change the frozen, closed action set.
- **WebSocket:** the upgrade handshake and framing would have to be written by hand without a dependency, which is more code for a one-way signal.
- **One stream per browser through a leader tab (Web Locks) or a SharedWorker:** fewer connections, but the CSP forbids workers, and a frozen leader tab would silence every other tab.
- **The CSRF token in the stream URL:** it would put a secret in a URL and add nothing. The stream carries no content, and any local process can read the token from `/demo` anyway (ADR-0009).

## Consequences and limits

- Each open viewer page holds one HTTP/1.1 connection. Chromium allows six per host and profile. With six or more pages of this server open in one browser profile, further requests wait until a page is closed. Nothing stale is shown meanwhile.
- A local process can open up to 16 streams and learn when the demo state changes, but not what it is. A local process that fills all 16 slots makes new pages show `OFFLINE` (fail closed). This is the existing limit that any local process can reach the loopback port (ADR-0009).
- Someone who knew a tab's random id could keep that tab from hearing about their own change. The id is only exchanged between that tab and this server.
- Latencies were measured on one machine, over loopback, in headless Edge 157. They are dominated by the time the server needs to evaluate the change.
- `TYPECHECK_NOT_RUN`.

## Evidence

- `tests/d2_v1a/b09-server-events.test.ts` (5 tests): the route, its messages, the own-change exclusion, request refusals, the stream cap and shutdown.
- `tests/d2_v1a/b09-live-client.test.ts` (8 tests): the controller and the stream helper on fake-DOM tabs and a fake EventSource.
- `tools/local-viewer/live-qa.ts`: 12 checks in real headless Edge with an independent HTTP client. It writes only to `--out`.

Results are in the local DEV1 B09 report, outside the repository.
