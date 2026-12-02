// D2-V0 browser entry (ADR-0008, ADR-0010, ADR-0011). Same-origin only. Wires the static shell to the controller in render.js.
import { followServer } from "./live.js";
import { createController, SCENARIO_LABEL, SCENARIOS, STATUS_TEXT } from "./render.js";

const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="d2-csrf"]')?.getAttribute("content") ?? "";

const regions = { status: $("status"), preview: $("preview-blocks"), queue: $("queue-body"), intake: $("intake-cards"), evidence: $("change-evidence") };
regions.status.textContent = STATUS_TEXT.IDLE;

// F1 (ADR-0010): while /demo holds a revocation the server answers 409 RIGHTS_WITHHELD and this page shows nothing.
const HELD_TEXT = "권리 보류: 데모(/demo)의 한 사례에서 기록 권리가 회수되었거나, 복원 뒤 새 데모 검토를 기다리고 있습니다. 미리보기를 보여 주지 않습니다.";
// B09 (ADR-0011): shown while the server event stream is down; nothing is requested or shown meanwhile.
const OFFLINE_TEXT = "연결 끊김: 서버 알림 연결이 끊겨 미리보기를 지웠습니다. 다시 연결되면 서버에 새로 묻습니다.";
let pending = 0;
let lastError = null;
let live = null;
let lastVersion = null;
let offline = false;
/** B09: the event stream is open but has not sent its first message yet; that message loads the page. */
const waiting = () => live !== null && lastVersion === null;

async function fetchPreview(scenarioId, signal) {
  if (offline || waiting()) {
    lastError = "OFFLINE";
    throw new Error("server event stream not open");
  }
  pending += 1;
  try {
    const res = await fetch("/api/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ReCollection-CSRF": token },
      body: JSON.stringify({ scenarioId }),
      signal, cache: "no-store", credentials: "same-origin", redirect: "error", referrerPolicy: "no-referrer",
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    lastError = res.status === 200 ? null : json !== null && typeof json.error === "string" ? json.error : `HTTP_${res.status}`;
    return { status: res.status, json };
  } catch (e) {
    lastError = "NETWORK_ERROR";
    throw e;
  } finally {
    pending -= 1;
  }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const scenarioButtons = new Map();
let current = "BASELINE_QUOTE";
let lastState = null;
const controller = createController({
  doc: document, regions, fetchPreview, sha256Hex,
  onSettled: (state, id) => {
    const down = state === "ERROR" && (offline || waiting());
    const held = !down && state === "ERROR" && lastError === "RIGHTS_WITHHELD";
    lastState = held ? "RIGHTS_WITHHELD" : down ? "OFFLINE" : state;
    document.body.setAttribute("data-settled", lastState);
    $("current-scenario").textContent = SCENARIO_LABEL[id];
    if (held || down) {
      regions.status.textContent = held ? HELD_TEXT : OFFLINE_TEXT;
      regions.status.setAttribute("data-state", lastState);
    }
  },
});

// Four screens: one visible at a time, switched by buttons that say which one is current.
const screens = ["intake", "queue", "preview", "change"];
function show(name) {
  for (const s of screens) {
    const on = s === name;
    $(`screen-${s}`).hidden = !on;
    const b = $(`nav-${s}`);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
}
for (const s of screens) $(`nav-${s}`).addEventListener("click", () => show(s));

for (const id of SCENARIOS) {
  const b = document.querySelector(`button[data-scenario="${id}"]`);
  scenarioButtons.set(id, b);
  b.addEventListener("click", () => {
    for (const [other, ob] of scenarioButtons) ob.setAttribute("aria-pressed", other === id ? "true" : "false");
    current = id;
    again();
  });
}

// F2 (ADR-0010): an announcement from a /demo tab of this server (the channel name is derived exactly as in demo-app.js)
// clears this page at once and requests the current scenario again. Back in the foreground, the page asks the server and
// repaints only if the answer is no longer a plain 200; restored from the back-forward cache or resumed, it starts over.
const CHANNEL_KIND = "recollection-demo-state";
const again = () => {
  if (!waiting()) controller.select(current);
};
async function recheck() {
  if (pending > 0 || offline || waiting()) return;
  let r = null;
  try {
    r = await fetchPreview(current, undefined);
  } catch {
    r = null;
  }
  if (r === null || r.status !== 200 || lastState === "RIGHTS_WITHHELD" || lastState === "ERROR") again();
}
if (typeof BroadcastChannel === "function") {
  sha256Hex(`recollection-demo-channel:${token}`).then((digest) => {
    const channel = new BroadcastChannel(`recollection-${digest.slice(0, 16)}`);
    channel.addEventListener("message", (e) => {
      const m = e.data;
      if (typeof m !== "object" || m === null || m.kind !== CHANNEL_KIND) return;
      // B09: a version this page already learned from the server event stream needs nothing more.
      if (Number.isSafeInteger(m.stateVersion) && lastVersion !== null && m.stateVersion <= lastVersion) return;
      again();
    });
    void recheck();
  }, () => undefined);
}
// B09 (ADR-0011): server event stream, also for changes made by another browser or a script. Its first message loads the
// page, so nothing is shown before the stream is open. A new version clears the page and asks again (409 while held). A
// broken or unreadable stream clears the page, and nothing is requested or shown until the stream is back. While the
// page is hidden a signal waits and is handed over first when the page is shown again.
const showing = () => ["preview", "queue", "intake", "evidence"].some((k) => regions[k].firstChild !== null);
function goOffline() {
  if (offline) return;
  offline = true;
  controller.select(current);
}
if (typeof EventSource === "function") {
  live = followServer({
    url: "/api/events", doc: document, EventSourceCtor: EventSource, isShowing: showing, onDown: goOffline,
    onVersion: (v) => {
      const changed = v !== lastVersion;
      lastVersion = v;
      if (offline) offline = false;
      else if (!changed) return;
      controller.select(current);
    },
  });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  live?.flush();
  void recheck();
});
window.addEventListener("focus", (e) => {
  if (e.target !== window) return;
  live?.flush();
  void recheck();
});
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  live?.restart();
  again();
});
document.addEventListener("resume", again);

show("preview");
scenarioButtons.get("BASELINE_QUOTE").setAttribute("aria-pressed", "true");
if (live === null) controller.select("BASELINE_QUOTE");
