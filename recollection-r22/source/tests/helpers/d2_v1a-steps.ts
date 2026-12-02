// D2-V1A step harness: runs the declarative steps of tests/fixtures/d2_v1a/D2_V1A_CASES.json against the loopback
// server and checks each expectation. Placeholders: $DRAFTS = draftsDigest of the last 200 response; $RECEIPT_Q1/2 =
// receiptDigest of that question's receipt in the last 200 response; $NAME = values[NAME]; $FORBIDDEN and
// $MODEL_QUESTIONS = contract lists. "save" after a STATE step stores a DEMO_MARK_REVIEWED request with that response's
// draftsDigest; after any other step it stores that step's resolved request. "replay" sends a saved request again.
import { readJson } from "./fixtures.ts";
import { raw } from "./d2_v0-http.ts";
import type { Reply } from "./d2_v0-http.ts";

export const V1A = readJson("tests/fixtures/d2_v1a/D2_V1A_CASES.json") as {
  contract: Record<string, any>; values: Record<string, string>;
  cases: { id: string; group: string; layer: string; steps?: Step[]; pure?: Record<string, any>; client?: Record<string, any>; browser?: Record<string, any>; node?: Record<string, any> }[];
};
export interface Step { request?: Record<string, unknown>; replay?: string; save?: string; expect: Record<string, any> }
export const caseOf = (id: string) => V1A.cases.find((c) => c.id === id) as (typeof V1A.cases)[number];

export function demoPost(port: number, token: string, body: string, override: Record<string, string | null> = {}): Promise<Reply> {
  const headers: Record<string, string> = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json", "X-ReCollection-CSRF": token };
  for (const [k, v] of Object.entries(override)) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  return raw(port, { method: "POST", path: "/api/demo", headers, body });
}

const keysDeep = (v: unknown, out: Set<string> = new Set()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) {
    out.add(k);
    keysDeep(x, out);
  }
  return out;
};

/** Run one case's steps from a fresh RESET. Returns problems ([] = pass) and the last response. */
export async function runSteps(port: number, token: string, id: string): Promise<{ problems: string[]; last: any }> {
  const c = caseOf(id);
  const p: string[] = [];
  const reset = await demoPost(port, token, JSON.stringify({ action: "RESET" }));
  if (reset.status !== 200) return { problems: [`RESET ${reset.status}`], last: null };
  let last: any = reset.json;
  const saved = new Map<string, string>();
  const resolve = (v: unknown): unknown => {
    if (typeof v !== "string" || !v.startsWith("$")) return v;
    const name = v.slice(1);
    if (name === "DRAFTS") return last?.draftsDigest;
    if (name === "RECEIPT_Q1" || name === "RECEIPT_Q2") return last?.receipts?.find((r: any) => r.questionId === name.slice(-2))?.receiptDigest;
    if (name === "FORBIDDEN") return V1A.contract.forbiddenResponseText;
    if (name === "MODEL_QUESTIONS") return V1A.contract.modelQuestionStrings;
    return V1A.values[name];
  };
  const resolveDeep = (v: unknown): unknown => Array.isArray(v) ? v.map(resolveDeep)
    : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveDeep(x)])) : resolve(v);
  for (const [i, s] of (c.steps ?? []).entries()) {
    const where = `${id} step ${i + 1}`;
    const body = s.replay !== undefined ? saved.get(s.replay) as string : JSON.stringify(resolveDeep(s.request));
    const r = await demoPost(port, token, body);
    const e = resolveDeep(s.expect) as Record<string, any>;
    if (r.status !== e.http) {
      p.push(`${where}: http ${r.status} != ${e.http} ${r.text.slice(0, 120)}`);
      continue;
    }
    const j = r.json as any;
    if (r.status !== 200) {
      if (e.error !== undefined && j?.error !== e.error) p.push(`${where}: error ${j?.error} != ${e.error}`);
      continue;
    }
    if (s.save !== undefined) saved.set(s.save, s.request?.action === "STATE" ? JSON.stringify({ action: "DEMO_MARK_REVIEWED", draftsDigest: j.draftsDigest }) : body);
    last = j;
    const eq = (label: string, a: unknown, b: unknown) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) p.push(`${where}: ${label} ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
    };
    const view = (q: string) => j.questions.find((x: any) => x.questionId === q);
    const receipt = (q: string) => j.receipts.find((x: any) => x.questionId === q);
    if (j.publishable !== false || j.historicalTruthVerified !== false || j.humanReviewed !== false || j.demoOnly !== true || j.mode !== "DEMO_SIMULATION") p.push(`${where}: demo flags`);
    if (e.reviewStatus !== undefined) eq("reviewStatus", j.review.status, e.reviewStatus);
    if (e.reviewId !== undefined) eq("reviewId", [...new Set(j.receipts.map((x: any) => x.reviewId))], [e.reviewId]);
    for (const k of ["questions", "receipts", "drafts", "choices"] as const) if (typeof e[k] === "number") eq(k, j[k].length, e[k]);
    if (e.b5Kind !== undefined) eq("b5Kind", j.b5.kind, e.b5Kind);
    if (e.b5Blocks !== undefined) eq("b5Blocks", j.b5.blocks.length, e.b5Blocks);
    if (e.b5OutputDigest !== undefined) eq("b5OutputDigest", j.b5.outputDigest, e.b5OutputDigest);
    if (e.b5Codes !== undefined) eq("b5Codes", j.b5.codes, e.b5Codes);
    if (e.modelDraft !== undefined) eq("modelDraft", j.modelDraft, e.modelDraft);
    if (e.lastChange !== undefined) eq("lastChange", j.lastChange, e.lastChange);
    if (e.ack !== undefined) eq("ack", j.ack, e.ack);
    if (Object.hasOwn(e, "completion")) eq("completion", j.completion, e.completion);
    for (const [q, fields] of Object.entries(e.receiptFields ?? {})) for (const [k, v] of Object.entries(fields as object)) eq(`${q}.${k}`, receipt(q)?.[k], v);
    for (const [q, t] of Object.entries(e.questionTexts ?? {})) eq(`${q} text`, view(q)?.trustedEditorialText, t);
    for (const [q, s2] of Object.entries(e.stances ?? {})) eq(`${q} stances`, view(q)?.options.map((o: any) => o.stance), s2);
    for (const [q, t] of Object.entries(e.optionTexts ?? {})) eq(`${q} options`, view(q)?.options.map((o: any) => o.text), t);
    for (const [q, refs] of Object.entries(e.sourceRefs ?? {})) eq(`${q} sourceRefs`, view(q)?.sourceRefs.map((x: any) => x.sourceRefId), refs);
    for (const [q, refs] of Object.entries(e.witness ?? {})) for (const [ref, w] of Object.entries(refs as object)) {
      const sr = view(q)?.sourceRefs.find((x: any) => x.sourceRefId === ref);
      eq(`${q}.${ref} witness`, { quote: sr?.quote, quoteSha256: sr?.quoteSha256 }, w);
    }
    for (const [q, ev] of Object.entries(e.choice ?? {})) eq(`${q} choice`, j.choices.find((x: any) => x.questionId === q), ev);
    for (const [q, reasons] of Object.entries(e.receiptReasons ?? {})) {
      const got: string[] = j.review.receiptChecks?.[q]?.reasons ?? [];
      for (const rs of reasons as string[]) if (!got.includes(rs)) p.push(`${where}: ${q} reasons lack ${rs} (${got.join(",")})`);
    }
    for (const s3 of (e.responseExcludes as string[] | undefined) ?? []) if (r.text.includes(s3)) p.push(`${where}: response contains ${s3}`);
    const keys = keysDeep(j);
    for (const k of (e.responseExcludesKeys as string[] | undefined) ?? []) if (keys.has(k)) p.push(`${where}: response has key ${k}`);
  }
  return { problems: p, last };
}
