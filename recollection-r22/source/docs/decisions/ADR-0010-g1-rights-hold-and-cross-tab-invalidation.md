# ADR-0010: DEV1 G1 patch A, one rights authority and cross-tab invalidation

Status: accepted for DEV1 G1 patch A (2026-11-18), local only. In scope: F1, F2, neutral labels for the two S04 ledger buttons (F4) and a DEMO_ONLY notice for the rights buttons (F5). Not in scope: patch B (receipt rights history, F3), the F6 digest oracle, the F7 rights-log bound, the M15 test and D2-V1B. The first limit below (changes made outside the browser) is resolved by ADR-0011.

## Context

The DEV1 audit of `ca941c5` reproduced two defects:

- F1: after a revocation on `/demo`, `POST /api/preview` still answered 200 with ARC-02 quotes, and the D2-V0 page `/` showed them.
- F2: a tab that was already open kept showing revoked content until it sent its own request, and a STATE answer computed before the revocation but delivered after it was painted.

The audit's proposed patch A used a 2-second poll and was not applied as written.

## Decisions

1. **One rights authority (F1).** `rightsHeld()` in `tools/local-viewer/server.ts` is true while the demo state's `rightsSincePrep` contains `REVOKED`, that is while rights are revoked, or restored but not yet re-reviewed. While it is true:
   - `POST /api/preview` answers 409 `RIGHTS_WITHHELD` after request validation;
   - `GET /` answers 409 with a static withheld page: no script, no token, no scenario control, no source text, a link to `/demo`;
   - `/demo` stays reachable so that rights can be restored or the demo reset. Its shell carries no source value (decision 7), and `/api/demo` already withholds content for every action.

   RESET or a fresh demo review ends the hold.
2. **Cross-tab invalidation (F2).** The pages share one `BroadcastChannel`, named from a SHA-256 of the per-server CSRF token, so tabs of another server run never mix. The token itself is not the name. A message is `{kind: "recollection-demo-state", stateVersion}`. `stateVersion` is the newest state version the sending tab accepted, or `null` when the outcome of its own change could not be confirmed (network failure or a rejected answer).
   - A `/demo` tab that receives a newer version clears its regions synchronously, shows `INVALIDATED` and asks again with a background STATE.
   - A `/` tab clears and requests its scenario again (409 while held).
   - Malformed messages and versions that are not newer are ignored.
3. **Stale-answer rejection (F2).** The `/demo` controller keeps the newest state version it knows of, from accepted answers and announcements. It never paints an answer with an older `stateVersion`. It asks again, at most twice, then shows ERROR. The existing sequence and AbortController guard still orders a tab's own requests.
4. **Foreground revalidation (F2).**
   - `visibilitychange` to visible and window `focus`: a background STATE on `/demo`, or a probe of the current scenario on `/`. Only a changed state repaints, so unsubmitted choices survive.
   - `pageshow` from the back-forward cache and `resume` after a freeze: clear first, then ask.
   - A background check never aborts or overtakes a pending user action; it runs once that action settles.
5. **Fail closed.** A network failure, a non-200 answer, a rejected answer or a stale answer leaves the content regions empty.
6. **No polling.** A timer was rejected:
   - the channel closes the same-browser gap within one answer time;
   - requests sent at arbitrary moments would interfere with the request-holding checks of the existing Edge QA (D2-V1A R05 and R06).

   Server push (SSE) was rejected for this patch as a larger change: a new streaming endpoint that cannot carry the CSRF header.
7. **F4 and F5.** The two S04 ledger buttons now read "ARC-02 상태 항목 바꾸기 (데모)" and "ARC-02 상태 항목 원래대로 (데모)": no field name and no value. The S04 screen and the withheld page say that the rights buttons are DEMO_ONLY and not a real rights decision. The `data-action` names are frozen and unchanged.

## Consequences and limits

- No tab announces a change made outside this browser profile, such as another browser or a script calling the API. An open tab that stays visible and focused keeps showing it until its next request, or a focus, visibility or resume event. Any new request from that tab is still withheld by the server (decision 1).
- Instant invalidation needs `BroadcastChannel`. Without it, only foreground revalidation applies.
- Patch B (F3), F6, F7 and M15 remain open.

## Evidence

- `tests/d2_v1a/g1-rights-hold.test.ts`: F1, F4 and F5 over HTTP.
- `tests/d2_v1a/g1-cross-tab.test.ts`: F2 on fake-DOM tabs that share one backend.
- `tools/local-viewer/rights-qa.ts`: real headless Edge with several tabs, including the revoke-to-hide latency. It writes only to `--out`.

Results are in the local DEV1 patch A report, outside the repository.
