// R1 static judge build (staging; ADR-0013 draft). The in-page stand-in for tools/local-viewer/server.ts. It runs in the
// visitor's own tab, so every judge has an independent session and no server holds shared state.
// - Trusted inputs: the same two frozen manifests and the same files the server reads. Each file is fetched as bytes,
//   checked against its manifest SHA-256 before it is decoded (strict UTF-8), and refused otherwise (fail closed).
// - Cases: the same catalog shape check as the server, then the unchanged loadDemoTrusted + caseProblems.
// - Requests: the same strict JSON parse, 1 KiB body bound, sessionAction/sessionView, rights hold on the preview
//   (RIGHTS_WITHHELD while any case holds a revocation) and the same error bodies as the server.
// No security decision is made here: every one of them is the engine's (src/), unchanged.
// What does not apply without a server: Host/Origin/CSRF/CORS headers (there is no network endpoint), the B09 event
// stream and its 16-stream cap (one tab has one session), and shared state between tabs (deliberately absent).
import { parseJsonText } from "./engine/src/contract/spec.js";
import { CASE_CATALOG_VERSION } from "./engine/src/demo-editorial/contract.js";
import { activeState, caseProblems, initialSession, loadDemoTrusted, sessionAction, sessionHeld, sessionView } from "./engine/src/demo-editorial/demo.js";
import { API_VERSION, buildPreviewResponse, MAX_BODY_BYTES, parsePreviewRequest } from "./engine/src/local-viewer/api.js";
import { catalogProblems, runScenario } from "./engine/src/local-viewer/scenarios.js";
import { sha256HexBytes } from "./node-crypto.js";

export const D2V0_MANIFEST = "reports/evidence/D2_V0_CASES_FROZEN_MANIFEST.json";
export const CASES_MANIFEST = "reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json";
export const CASES_CATALOG = "viewer/demo-cases.json";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/** A reader that returns a file only if its exact path is listed in `manifestRel` with the same SHA-256 (fail closed). */
async function manifestReader(fetchBytes, manifestRel) {
  const manifest = JSON.parse(decoder.decode(await fetchBytes(manifestRel)));
  const files = manifest !== null && typeof manifest === "object" ? manifest.files : undefined;
  if (files === null || typeof files !== "object") throw new Error(`trusted manifest unreadable: ${manifestRel}`);
  return async (rel) => {
    if (typeof rel !== "string" || !Object.hasOwn(files, rel)) throw new Error(`trusted input does not match the frozen manifest: ${String(rel)}`);
    const bytes = await fetchBytes(rel);
    if (sha256HexBytes(bytes) !== files[rel]) throw new Error(`trusted input does not match the frozen manifest: ${rel}`);
    return decoder.decode(bytes);
  };
}

/** Same top-level catalog check as readCaseCatalog() in tools/local-viewer/server.ts. */
function catalogDefs(cat) {
  const keys = Object.keys(cat).sort().join(",");
  if (keys !== "cases,catalogVersion,defaultCaseId,note" || cat.catalogVersion !== CASE_CATALOG_VERSION || !Array.isArray(cat.cases) || cat.cases.length < 1 || cat.cases.length > 8) {
    throw new Error("demo case catalog rejected: shape");
  }
  const ids = cat.cases.map((d) => (typeof d === "object" && d !== null ? d.caseId : null));
  if (new Set(ids).size !== ids.length || !ids.includes(cat.defaultCaseId)) throw new Error("demo case catalog rejected: case ids");
  for (const d of cat.cases) if (typeof d.fixtures !== "object" || d.fixtures === null) throw new Error("demo case catalog rejected: fixtures");
  return cat.cases;
}

/** Load and check every trusted input, the way the server does at start. `fetchBytes(rel)` resolves to a Uint8Array. */
export async function loadHost(fetchBytes) {
  const read0 = await manifestReader(fetchBytes, D2V0_MANIFEST);
  const scenCat = JSON.parse(await read0("viewer/scenarios.json"));
  const problems = catalogProblems(scenCat);
  if (problems.length > 0) throw new Error(`scenario catalog rejected: ${problems.join(",")}`);
  const specTexts = {};
  for (const [name, rel] of Object.entries(scenCat.fixtures.specs)) specTexts[name] = await read0(rel);
  const trusted = { catalog: scenCat, specTexts, snapshot: JSON.parse(await read0(scenCat.fixtures.snapshot)), register: JSON.parse(await read0(scenCat.fixtures.register)) };

  const readC = await manifestReader(fetchBytes, CASES_MANIFEST);
  const caseCat = JSON.parse(await readC(CASES_CATALOG));
  const defs = catalogDefs(caseCat);
  const cases = {};
  for (const def of defs) {
    const demoCase = { ...def, previewSpecText: await readC(def.fixtures.previewSpec), draftSpecText: await readC(def.fixtures.draftSpec) };
    const caseBase = { catalog: trusted.catalog, specTexts: {}, snapshot: JSON.parse(await readC(def.fixtures.snapshot)), register: JSON.parse(await readC(def.fixtures.register)), demoCase };
    const t = loadDemoTrusted(caseBase, JSON.parse(await readC(def.fixtures.editorial)));
    const p = caseProblems(t);
    if (p.length > 0) throw new Error(`demo case rejected: ${String(def.caseId)}: ${p.join(",")}`);
    cases[def.caseId] = t;
  }
  const demoCases = { defaultCaseId: caseCat.defaultCaseId, order: defs.map((d) => d.caseId), cases };
  return createHost(trusted, demoCases);
}

const error = (status, code) => ({ status, text: JSON.stringify({ apiVersion: API_VERSION, error: code }) });

/** One in-memory session, as in the server process, but owned by this tab only. */
export function createHost(trusted, demoCases) {
  let session = initialSession(demoCases);
  const baseline = runScenario(trusted, "BASELINE_QUOTE");
  const listeners = new Set();
  const bounded = (text) => typeof text === "string" && encoder.encode(text).length <= MAX_BODY_BYTES;
  function demo(text) {
    if (!bounded(text)) return error(413, "BODY_TOO_LARGE");
    try {
      const parsed = parseJsonText(text);
      if (parsed.issues.length > 0) return error(400, "INVALID_JSON");
      const r = sessionAction(demoCases, session, parsed.value);
      if (r.status !== 200) return error(r.status, r.error ?? "REJECTED");
      const changed = activeState(r.session).stateVersion !== activeState(session).stateVersion;
      session = r.session;
      const text2 = JSON.stringify(sessionView(demoCases, session, r.ack));
      if (changed) {
        const v = activeState(session).stateVersion;
        for (const l of listeners) setTimeout(() => l(v), 0);
      }
      return { status: 200, text: text2 };
    } catch {
      return error(500, "INTERNAL_ERROR");
    }
  }
  function preview(text) {
    if (!bounded(text)) return error(413, "BODY_TOO_LARGE");
    try {
      const parsed = parsePreviewRequest(text);
      if (!parsed.ok) return error(400, parsed.reason);
      if (sessionHeld(session)) return error(409, "RIGHTS_WITHHELD");
      return { status: 200, text: JSON.stringify(buildPreviewResponse(runScenario(trusted, parsed.scenarioId), baseline)) };
    } catch {
      return error(500, "INTERNAL_ERROR");
    }
  }
  return {
    demo, preview,
    /** Called with the new state version after every change (the in-page counterpart of the B09 event stream). */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    held: () => sessionHeld(session),
  };
}

/**
 * Wrap a handler like fetch: the answer is computed when the request is made (as the server does) and delivered on a
 * later task, so the controllers' ordering, abort and stale-answer rules are exercised as they are over HTTP.
 */
export function transport(handler, deliver = (f) => setTimeout(f, 0)) {
  return (body, signal) => new Promise((ok, fail) => {
    const res = handler(typeof body === "string" ? body : JSON.stringify(body));
    deliver(() => {
      if (signal?.aborted) {
        fail(new DOMException("aborted", "AbortError"));
        return;
      }
      let json = null;
      try {
        json = JSON.parse(res.text);
      } catch {
        json = null;
      }
      ok({ status: res.status, json });
    });
  });
}
