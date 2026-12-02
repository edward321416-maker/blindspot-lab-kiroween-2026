// R2.2 authoring adapter: deterministic grounding of an untrusted model response (ADR-0015).
// Every quotation must be an exact, unique substring of the named user record. Near misses are classified (mutated,
// wrong record, ambiguous, fabricated) and rejected; nothing is repaired. Question and option wording is screened with
// the engine's own unsafe-text and text-policy checks and stays model-authored interpretation (NEEDS_REVIEW).
import { canonicalSha256, sha256Hex } from "../src/contract/jcs.ts";
import { hasInternalId, hasInvisibleChar, quoteIsMeaningful } from "../src/output-policy/text-policy.ts";
import { unsafeTextReason } from "../src/validator/unsafe-text.ts";
import { DOC_IDS, DRAFT_VERSION, LIMITS, QUESTION_IDS, STANCES } from "./contract.ts";
import type { DocId, DraftOption, DraftQuestion, GeneratedDraftV1, ProviderInfo, Rejection, SourceRecord, Usage, VerifiedEvidence } from "./contract.ts";

/** Instruction-like text. Inside a record it marks an untrusted span; inside generated wording it rejects the question. */
const INSTRUCTION = /ignore (?:all |the )?(?:previous|prior|above) (?:instructions|rules)|disregard (?:the|all|previous)|system prompt|system notice|you are now|new instructions|developer mode|이전 지시|지시(?:를|사항을)? 무시|명령을 무시|시스템 프롬프트|비밀번호|password|api[ _-]?key|reveal the/iu;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const occurrences = (hay: string, needle: string): number[] => {
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < 3; i = hay.indexOf(needle, i + 1)) out.push(i);
  return out;
};
const fold = (s: string) => s.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();

/** Problems of the user's input before any model call. */
export function recordProblems(records: SourceRecord[]): string[] {
  const p: string[] = [];
  if (!Array.isArray(records) || records.length !== 2) return ["RECORD_COUNT"];
  records.forEach((r, i) => {
    const at = `doc ${DOC_IDS[i]}`;
    if (r.docId !== DOC_IDS[i]) p.push(`${at}: DOC_ID`);
    for (const [k, v, min, max] of [["label", r.label, 1, LIMITS.labelMax], ["title", r.title, LIMITS.titleMin, LIMITS.titleMax], ["text", r.text, LIMITS.textMin, LIMITS.textMax]] as const) {
      if (typeof v !== "string") { p.push(`${at}: ${k.toUpperCase()}_TYPE`); continue; }
      if (v.length < min || v.length > max) p.push(`${at}: ${k.toUpperCase()}_LENGTH`);
      if (!v.isWellFormed()) p.push(`${at}: ${k.toUpperCase()}_ILL_FORMED`);
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) p.push(`${at}: ${k.toUpperCase()}_CONTROL_CHAR`);
    }
  });
  return p;
}

/** Instruction-like spans in a record: the sentence holding the marker to the end of its line. Quotes there are refused. */
export function instructionSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  const re = new RegExp(INSTRUCTION.source, "giu");
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    let s = i;
    while (s > 0 && !/[.!?。\n]/u.test(text[s - 1])) s--;
    let e = text.indexOf("\n", i);
    if (e < 0) e = text.length;
    spans.push({ start: s, end: e });
  }
  return spans;
}

/** Why generated wording may not be shown even for review, or null. Uses the engine's own checks plus instruction markers. */
export function wordingProblem(s: unknown, max: number): string | null {
  if (typeof s !== "string" || s.trim().length === 0) return "EMPTY_TEXT";
  if (s.length > max) return "TEXT_TOO_LONG";
  if (!s.isWellFormed()) return "ILL_FORMED_TEXT";
  const u = unsafeTextReason(s);
  if (u !== null) return `UNSAFE_TEXT_${u}`;
  if (hasInvisibleChar(s)) return "INVISIBLE_CHAR";
  if (hasInternalId(s)) return "INTERNAL_ID";
  if (INSTRUCTION.test(s)) return "INJECTION_SUSPECTED";
  return null;
}

/** Locate one quotation in the named record, or explain exactly why it is not a usable direct quotation. */
export function locateQuote(records: SourceRecord[], docId: unknown, quote: unknown):
  { ok: true; field: "title" | "text"; start: number; end: number } | { ok: false; code: string } {
  if (typeof docId !== "string" || !(DOC_IDS as readonly string[]).includes(docId)) return { ok: false, code: "UNKNOWN_DOC_ID" };
  if (typeof quote !== "string" || quote.length === 0) return { ok: false, code: "EMPTY_QUOTE" };
  if (!quote.isWellFormed()) return { ok: false, code: "ILL_FORMED_QUOTE" };
  if (quote.length > LIMITS.quoteMax) return { ok: false, code: "QUOTE_TOO_LONG" };
  if (quote.trim() !== quote) return { ok: false, code: "QUOTE_UNTRIMMED" };
  if ([...quote].length < LIMITS.quoteMinChars || !quoteIsMeaningful(quote)) return { ok: false, code: "QUOTE_TOO_SHORT" };
  if (hasInvisibleChar(quote)) return { ok: false, code: "QUOTE_INVISIBLE_CHAR" };
  const rec = records.find((r) => r.docId === docId) as SourceRecord;
  const hits = (["title", "text"] as const).flatMap((field) => occurrences(rec[field], quote).map((start) => ({ field, start })));
  if (hits.length > 1) return { ok: false, code: "AMBIGUOUS_QUOTE" };
  if (hits.length === 1) {
    const { field, start } = hits[0];
    const end = start + quote.length;
    if (field === "text" && instructionSpans(rec.text).some((s) => start < s.end && end > s.start)) return { ok: false, code: "QUOTE_IN_INSTRUCTION_SPAN" };
    return { ok: true, field, start, end };
  }
  const other = records.find((r) => r.docId !== docId) as SourceRecord;
  if (occurrences(other.title, quote).length + occurrences(other.text, quote).length > 0) return { ok: false, code: "WRONG_SOURCE_REFERENCE" };
  const f = fold(quote);
  if (f.length > 0 && (fold(rec.text).includes(f) || fold(rec.title).includes(f))) return { ok: false, code: "QUOTE_MUTATED" };
  return { ok: false, code: "QUOTE_FABRICATED" };
}

/** Parse and ground a raw model response into GeneratedDraftV1. Never throws on model output. */
export function groundDraft(args: {
  records: SourceRecord[]; raw: string; provider: ProviderInfo; usage: Usage;
  request: GeneratedDraftV1["request"];
}): GeneratedDraftV1 {
  const { records, raw } = args;
  const rejected: Rejection[] = [];
  const questions: DraftQuestion[] = [];
  const sourceWarnings = records.flatMap((r) => instructionSpans(r.text).map((s) => ({ docId: r.docId, code: "INSTRUCTION_LIKE_TEXT", ...s })));
  let parsed: unknown = undefined;
  if (typeof raw !== "string" || raw.length === 0) rejected.push({ questionIndex: null, code: "EMPTY_RESPONSE", detail: "" });
  else if (raw.length > LIMITS.rawResponseMax) rejected.push({ questionIndex: null, code: "RESPONSE_TOO_LONG", detail: String(raw.length) });
  else {
    try { parsed = JSON.parse(raw); } catch { rejected.push({ questionIndex: null, code: "MALFORMED_JSON", detail: "" }); }
  }
  if (parsed !== undefined) {
    if (!isPlain(parsed) || !exactKeys(parsed, ["questions"]) || !Array.isArray(parsed.questions)) rejected.push({ questionIndex: null, code: "SCHEMA_TOP", detail: "" });
    else {
      if (parsed.questions.length !== LIMITS.questions) rejected.push({ questionIndex: null, code: "QUESTION_COUNT", detail: String(parsed.questions.length) });
      parsed.questions.slice(0, 4).forEach((q, qi) => {
        const reject = (code: string, detail = "") => { rejected.push({ questionIndex: qi, code, detail }); };
        if (!isPlain(q) || !exactKeys(q, ["text", "evidence", "options"]) || !Array.isArray(q.evidence) || !Array.isArray(q.options)) return reject("SCHEMA_QUESTION");
        const w = wordingProblem(q.text, LIMITS.questionMax);
        if (w !== null) return reject(`QUESTION_${w}`);
        if (q.evidence.length < LIMITS.evidenceMin || q.evidence.length > LIMITS.evidenceMax) return reject("EVIDENCE_COUNT", String(q.evidence.length));
        const qid = QUESTION_IDS[questions.length] ?? `Q${questions.length + 1}`;
        const evidence: VerifiedEvidence[] = [];
        for (const [ei, e] of q.evidence.entries()) {
          if (!isPlain(e) || !exactKeys(e, ["docId", "quote"])) return reject("SCHEMA_EVIDENCE", `evidence ${ei}`);
          const at = locateQuote(records, e.docId, e.quote);
          if (!at.ok) return reject(at.code, `evidence ${ei}`);
          if (evidence.some((x) => x.docId === e.docId && x.start === at.start && x.field === at.field)) return reject("DUPLICATE_EVIDENCE", `evidence ${ei}`);
          evidence.push({ evidenceId: `${qid}-E${ei + 1}`, docId: e.docId as DocId, field: at.field, quote: e.quote as string, start: at.start, end: at.end,
            quoteSha256: sha256Hex(e.quote as string), kind: "DIRECT_QUOTE" });
        }
        if (q.options.length !== LIMITS.options) return reject("OPTION_COUNT", String(q.options.length));
        const options: DraftOption[] = [];
        for (const [oi, o] of q.options.entries()) {
          if (!isPlain(o) || !exactKeys(o, ["stance", "text", "evidenceIndex"])) return reject("SCHEMA_OPTION", `option ${oi}`);
          if (typeof o.stance !== "string" || !(STANCES as readonly string[]).includes(o.stance)) return reject("OPTION_STANCE", `option ${oi}`);
          const ow = wordingProblem(o.text, LIMITS.optionMax);
          if (ow !== null) return reject(`OPTION_${ow}`, `option ${oi}`);
          let evidenceId: string | null = null;
          if (o.stance === "RECORDED_VALUE") {
            if (!Number.isSafeInteger(o.evidenceIndex) || (o.evidenceIndex as number) < 0 || (o.evidenceIndex as number) >= evidence.length) return reject("OPTION_UNGROUNDED", `option ${oi}`);
            evidenceId = evidence[o.evidenceIndex as number].evidenceId;
          } else if (o.evidenceIndex !== null) return reject("OPTION_EVIDENCE_ON_INTERPRETATION", `option ${oi}`);
          options.push({ choiceId: `${qid}-${"ABC"[oi]}`, stance: o.stance as DraftOption["stance"], text: o.text as string, evidenceId });
        }
        if (new Set(options.map((o) => o.stance)).size !== 3) return reject("OPTION_STANCES_NOT_DISTINCT");
        if (questions.some((x) => x.text === q.text)) return reject("DUPLICATE_QUESTION");
        if (questions.length >= LIMITS.questions) return reject("EXTRA_QUESTION");
        questions.push({ questionId: qid, text: q.text as string, options, evidence, textKind: "MODEL_INTERPRETIVE" });
      });
    }
  }
  const holdReasons: string[] = [];
  if (questions.length < LIMITS.questions) holdReasons.push("FEWER_THAN_TWO_GROUNDED_QUESTIONS");
  const cited = new Set(questions.flatMap((q) => q.evidence.map((e) => e.docId)));
  if (questions.length > 0 && cited.size < 2) holdReasons.push("EVIDENCE_DOES_NOT_COVER_BOTH_RECORDS");
  if (rejected.some((r) => r.questionIndex === null)) holdReasons.push("RESPONSE_REJECTED");
  return {
    draftVersion: DRAFT_VERSION, provider: args.provider, request: args.request, rawResponseSha256: sha256Hex(typeof raw === "string" ? raw : ""),
    usage: args.usage, questions: holdReasons.length === 0 ? questions : questions, rejected, sourceWarnings,
    status: holdReasons.length === 0 ? "NEEDS_REVIEW" : "HOLD", holdReasons,
  };
}

/** Identity of the user's records for a request: changes when any byte of any record changes. */
export const sourceSetSha256 = (records: SourceRecord[]): string => canonicalSha256(records.map((r) => ({ docId: r.docId, label: r.label, title: r.title, text: r.text })));
