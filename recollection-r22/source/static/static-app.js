// R1 static judge build (staging; ADR-0013 draft): browser entry. It wires the unchanged demo controller
// (viewer/demo-render.js) and the unchanged D2-V0 preview controller (viewer/render.js) to the in-page host instead of
// HTTP. Every answer still passes the controllers' full validation and digest check before anything is drawn.
// Same-origin static files only: no API, no event stream, no BroadcastChannel, no storage, no cookies.
import "./node-shims.js";
import { createDemoController, DEMO_STATUS } from "./viewer/demo-render.js";
import { createController, SCENARIO_LABEL, SCENARIOS } from "./viewer/render.js";
import { loadHost, transport } from "./static-host.js";

const $ = (id) => document.getElementById(id);
const HELD_TEXT = "권리 보류: 이 탭의 한 사례에서 기록 권리가 회수되었거나, 복원 뒤 새 데모 검토를 기다리고 있습니다. 미리보기를 보여 주지 않습니다.";
const LOAD_FAILED = {
  MANIFEST_MISMATCH: "시작 거부: 신뢰 입력 파일이 동결 매니페스트의 SHA-256과 맞지 않아 아무것도 보여 주지 않습니다 (fail closed).",
  CASE_REJECTED: "시작 거부: 사례 정의가 자기 기록·권리 대장·spec 검사를 통과하지 못해 아무것도 보여 주지 않습니다 (fail closed).",
  UNREACHABLE: "시작 거부: 신뢰 입력 파일을 읽을 수 없어 아무것도 보여 주지 않습니다. 연결을 확인한 뒤 새로 고치세요 (fail closed).",
  OTHER: "시작 거부: 신뢰 입력 확인에 실패해 아무것도 보여 주지 않습니다 (fail closed).",
};
/** Which start-up check failed, from the loader's error message (the message itself is not shown). */
function failureCause(e) {
  const m = e instanceof Error ? e.message : "";
  if (/does not match the frozen manifest|manifest unreadable/.test(m)) return "MANIFEST_MISMATCH";
  if (/demo case rejected|scenario catalog rejected|demo case catalog rejected/.test(m)) return "CASE_REJECTED";
  if (/^HTTP \d+|Failed to fetch|NetworkError|network/i.test(m) || e instanceof TypeError) return "UNREACHABLE";
  return "OTHER";
}

async function fetchBytes(rel) {
  const res = await fetch(`data/${rel}`, { cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${rel}`);
  return new Uint8Array(await res.arrayBuffer());
}
async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const screens = ["intake", "editorial", "visitor", "change", "preview"];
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
let focusKey = null;
document.addEventListener("focusin", (e) => {
  focusKey = e.target instanceof HTMLElement ? e.target.getAttribute("data-focus-key") : null;
});

async function main() {
  const status = $("status");
  status.textContent = DEMO_STATUS.LOADING;
  show("intake");
  let host;
  try {
    host = await loadHost(fetchBytes);
  } catch (e) {
    const cause = failureCause(e);
    status.textContent = LOAD_FAILED[cause];
    status.setAttribute("data-state", "LOAD_FAILED");
    status.setAttribute("data-cause", cause);
    document.body.setAttribute("data-settled", "LOAD_FAILED");
    return;
  }
  const regions = { status, intake: $("intake-cards"), editorial: $("editorial-body"), preview: $("visitor-preview"), questions: $("visitor-questions"),
    change: $("change-body"), trace: $("visitor-trace") };
  const controller = createDemoController({
    doc: document, regions, post: transport(host.demo), sha256Hex,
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
  const STATIC_ACTIONS = ["SET_LEDGER_IN_SERVICE", "SET_LEDGER_NOT_RECORDED", "NO_OP_REWRITE", "REVOKE_RIGHTS", "RESTORE_RIGHTS", "RESET", "STATE"];
  for (const b of document.querySelectorAll("button[data-action]")) {
    const action = b.getAttribute("data-action");
    if (STATIC_ACTIONS.includes(action)) b.addEventListener("click", () => controller.act({ action }));
  }

  // The D2-V0 preview (fifth screen) shares this tab's session, so the rights hold covers it exactly as GET / and
  // POST /api/preview are covered on the server.
  const pvRegions = { status: $("pv-status"), preview: $("pv-blocks"), queue: $("pv-queue"), intake: $("pv-intake"), evidence: $("pv-evidence") };
  const previewOf = transport(host.preview);
  let lastError = null;
  const fetchPreview = async (scenarioId, signal) => {
    const r = await previewOf({ scenarioId }, signal);
    lastError = r.status === 200 ? null : typeof r.json?.error === "string" ? r.json.error : `HTTP_${r.status}`;
    return r;
  };
  let current = "BASELINE_QUOTE";
  const pv = createController({
    doc: document, regions: pvRegions, fetchPreview, sha256Hex,
    onSettled: (state, id) => {
      const held = state === "ERROR" && lastError === "RIGHTS_WITHHELD";
      document.body.setAttribute("data-preview", held ? "RIGHTS_WITHHELD" : state);
      $("current-scenario").textContent = SCENARIO_LABEL[id];
      if (held) {
        pvRegions.status.textContent = HELD_TEXT;
        pvRegions.status.setAttribute("data-state", "RIGHTS_WITHHELD");
      }
    },
  });
  for (const id of SCENARIOS) {
    const b = document.querySelector(`button[data-scenario="${id}"]`);
    b.addEventListener("click", () => {
      for (const o of document.querySelectorAll("button[data-scenario]")) o.setAttribute("aria-pressed", o === b ? "true" : "false");
      current = id;
      void pv.select(current);
    });
  }
  // Every change of this tab's session clears the preview and asks again (409 while held): the in-page counterpart of
  // the server event stream. The demo screens learn their own changes from their own answers.
  host.onChange(() => void pv.select(current));
  await controller.act({ action: "STATE" });
  await pv.select(current);
}
void main();
