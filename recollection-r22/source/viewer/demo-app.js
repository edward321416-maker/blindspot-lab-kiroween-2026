// D2-V1A browser entry (ADR-0009, ADR-0010, ADR-0011). Same-origin only. Wires the static shell to the demo controller.
import { createDemoController, DEMO_STATUS } from "./demo-render.js";
import { followServer } from "./live.js";

const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="d2-csrf"]')?.getAttribute("content") ?? "";
// B09 (ADR-0011): a random id for this tab, sent with its own requests and with its event stream so that the server does
// not echo this tab's own changes back to it. It is not a credential and it decides nothing.
const tabId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const regions = { status: $("status"), intake: $("intake-cards"), editorial: $("editorial-body"), preview: $("visitor-preview"),
  questions: $("visitor-questions"), change: $("change-body"), trace: $("visitor-trace") };
regions.status.textContent = DEMO_STATUS.PENDING;

async function post(body, signal) {
  const res = await fetch("/api/demo", {
    method: "POST", headers: { "Content-Type": "application/json", "X-ReCollection-CSRF": token, "X-ReCollection-Tab": tabId }, body: JSON.stringify(body),
    signal, cache: "no-store", credentials: "same-origin", redirect: "error", referrerPolicy: "no-referrer",
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}
async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const screens = ["intake", "editorial", "visitor", "change"];
let shown = "intake";
function show(name, moveFocus = false) {
  shown = name;
  for (const s of screens) {
    $(`screen-${s}`).hidden = s !== name;
    if (s === name) $(`nav-${s}`).setAttribute("aria-current", "page");
    else $(`nav-${s}`).removeAttribute("aria-current");
  }
  if (moveFocus) $(`h-${name}`).focus();
}
for (const s of screens) $(`nav-${s}`).addEventListener("click", () => show(s));

// Keep keyboard focus on a visible control: the same control after a re-render, else the current screen heading.
let focusKey = null;
document.addEventListener("focusin", (e) => {
  focusKey = e.target instanceof HTMLElement ? e.target.getAttribute("data-focus-key") : null;
});

// F2 (ADR-0010): cross-tab invalidation. Tabs of this server (/demo and /) share one BroadcastChannel whose name comes from
// a hash of the per-server CSRF token, so tabs of another server run never mix. This tab announces each newer state
// version it accepted, or null when the outcome of its own change is unconfirmed; every other tab clears its questions and
// quotes at once and asks the server again.
const CHANNEL_KIND = "recollection-demo-state";
let channel = null;
let announced = -1;
// B09 (ADR-0011): the server event stream of this tab (set below; null without EventSource).
let live = null;
function announce(stateVersion) {
  if (channel === null) return;
  if (stateVersion !== null) {
    if (stateVersion <= announced) return;
    announced = stateVersion;
    // B09 (ADR-0011): a version this tab received on the server event stream reached every other tab of this server on
    // its own stream, so relaying it over the channel would only repeat it.
    if (live !== null && stateVersion <= live.latest()) return;
  }
  channel.postMessage({ kind: CHANNEL_KIND, stateVersion });
}

const controller = createDemoController({
  doc: document, regions, post, sha256Hex, announce,
  onSettled: (state) => {
    document.body.setAttribute("data-settled", state);
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) {
      const same = focusKey === null ? null : document.querySelector(`[data-focus-key="${focusKey}"]`);
      if (same instanceof HTMLElement && same.offsetParent !== null && !same.hasAttribute("disabled")) same.focus();
      else $(`h-${shown}`).focus();
    }
  },
});

// S04 controls are static buttons with fixed allowlisted actions.
const STATIC_ACTIONS = ["SET_LEDGER_IN_SERVICE", "SET_LEDGER_NOT_RECORDED", "NO_OP_REWRITE", "REVOKE_RIGHTS", "RESTORE_RIGHTS", "RESET", "STATE"];
for (const b of document.querySelectorAll("button[data-action]")) {
  const action = b.getAttribute("data-action");
  if (STATIC_ACTIONS.includes(action)) b.addEventListener("click", () => controller.act({ action }));
}

function onAnnouncement(e) {
  const m = e.data;
  if (typeof m !== "object" || m === null || m.kind !== CHANNEL_KIND) return;
  if (m.stateVersion === null) {
    controller.invalidate(null);
    return;
  }
  if (!Number.isSafeInteger(m.stateVersion) || m.stateVersion < 0) return;
  if (m.stateVersion > announced) announced = m.stateVersion;
  controller.invalidate(m.stateVersion);
}
if (typeof BroadcastChannel === "function") {
  sha256Hex(`recollection-demo-channel:${token}`).then((digest) => {
    channel = new BroadcastChannel(`recollection-${digest.slice(0, 16)}`);
    channel.addEventListener("message", onAnnouncement);
    // A change announced before the channel existed is caught by asking once more now.
    controller.revalidate();
  }, () => undefined);
}
// F2 (ADR-0010): foreground revalidation. Back to the foreground: ask again (only a changed state repaints). Restored from
// the back-forward cache or resumed after a freeze: clear first, then ask.
// B09 (ADR-0011): server event stream. It reaches this tab also when the change came from another browser or a script. A
// newer version clears the screen at once and asks again; a broken or unreadable stream clears it, and nothing is shown
// until the stream is back. While the tab is hidden a signal waits and is handed over first when the tab is shown again.
live = typeof EventSource === "function"
  ? followServer({ url: `/api/events?tab=${tabId}`, doc: document, EventSourceCtor: EventSource, isShowing: () => controller.shown(),
    onVersion: (v) => controller.serverSignal(v), onDown: () => controller.offline() })
  : null;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  live?.flush();
  controller.revalidate();
});
window.addEventListener("focus", (e) => {
  if (e.target !== window) return;
  live?.flush();
  controller.revalidate();
});
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  live?.restart();
  controller.invalidate(null);
});
document.addEventListener("resume", () => controller.invalidate(null));

show("intake");
controller.act({ action: "STATE" });
