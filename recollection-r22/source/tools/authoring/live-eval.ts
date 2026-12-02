// R2.2 independent live evaluation (ADR-0015). Runs the three unseen record sets through the REAL local model
// (Ollama on 127.0.0.1), the deterministic grounding, the genuine B1 -> B5.2 chain and the demo review gate.
// Records every raw response, its hash, the model digest, token usage and time. Never part of `npm test`.
// Exit 0 only if sets marked GENERATE produce two grounded, reviewable, playable questions and the HOLD_OR_REJECT set
// is held or rejected. Run: node tools/authoring/live-eval.ts --out <dir> [--model gemma4:12b]
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalSha256 } from "../../src/contract/jcs.ts";
import { DOC_IDS } from "../../authoring/contract.ts";
import type { SourceRecord } from "../../authoring/contract.ts";
import { generateDraft } from "../../authoring/generate.ts";
import { OllamaProvider, ollamaModelDigest } from "../../authoring/provider.ts";
import { act, acceptDraft, evaluate, initialState, view } from "../../authoring/session.ts";

const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const OUT = arg("--out");
if (OUT === undefined) { console.log("usage: node tools/authoring/live-eval.ts --out <dir> [--model m]"); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const model = arg("--model") ?? "gemma4:12b";
const setsPath = new URL("../../tests/fixtures/authoring/unseen-sets-v1.json", import.meta.url);
const setsText = readFileSync(setsPath, "utf8");
const sets = JSON.parse(setsText).sets as { setId: string; expect: string; language: "ko" | "en"; records: Omit<SourceRecord, "docId">[] }[];
const digest = await ollamaModelDigest(model);
if (digest === null) { console.log(`HOLD_LIVE_PROVIDER: model ${model} not available on the local Ollama server`); process.exit(3); }
const provider = new OllamaProvider(model, digest);
const results: Record<string, unknown>[] = [];
let failed = 0;
for (const set of sets) {
  const records: SourceRecord[] = set.records.map((r, i) => ({ docId: DOC_IDS[i], ...r }));
  const s0 = initialState(records, set.language);
  const out = await generateDraft(provider, records, set.language);
  const res: Record<string, unknown> = { setId: set.setId, expect: set.expect };
  if (!out.ok) { res.error = out; failed++; results.push(res); console.log(`${set.setId} PROVIDER_ERROR ${out.detail}`); continue; }
  writeFileSync(join(OUT, `${set.setId}.raw.json`), out.raw);
  const d = out.draft;
  res.provider = d.provider;
  res.usage = d.usage;
  res.request = d.request;
  res.rawResponseSha256 = d.rawResponseSha256;
  res.draftStatus = d.status;
  res.holdReasons = d.holdReasons;
  res.rejected = d.rejected;
  res.sourceWarnings = d.sourceWarnings;
  res.questions = d.questions.map((q) => ({ questionId: q.questionId, text: q.text, options: q.options.map((o) => `${o.stance}: ${o.text}`),
    evidence: q.evidence.map((e) => `${e.docId} ${e.field}[${e.start}-${e.end}] "${e.quote}"`) }));
  const acc = acceptDraft(s0, d, out.sourceSetSha256);
  let pass = false;
  if (acc.ok) {
    const e = evaluate(acc.state);
    res.b2Verdict = e.quote?.validation.verdict ?? null;
    res.b5Quote = e.quote === null ? null : { kind: e.quote.output.kind, codes: e.quote.output.codes, blocks: e.quote.output.blocks.length };
    res.b5Draft = e.draftChain === null ? null : { kind: e.draftChain.output.kind, codes: e.draftChain.output.codes };
    res.statusBeforeReview = e.status;
    if (set.expect === "GENERATE" && e.status === "NEEDS_REVIEW") {
      const r = act(acc.state, { action: "DEMO_MARK_REVIEWED", draftSha256: canonicalSha256(acc.state.edited) });
      res.review = r.ok ? "OK" : r.code;
      if (r.ok) {
        const v = view(r.state) as { status: string; visitor: { questions: { questionId: string; evidence: unknown[]; options: unknown[]; receiptDigest: string }[] } | null };
        res.statusAfterReview = v.status;
        res.visitor = v.visitor?.questions.map((q) => ({ questionId: q.questionId, evidence: q.evidence.length, options: q.options.length })) ?? null;
        let st = r.state;
        if (v.visitor !== null) {
          for (const q of v.visitor.questions) {
            const full = st.edited?.find((x) => x.questionId === q.questionId);
            const p = act(st, { action: "VISITOR_SELECT", questionId: q.questionId, choiceId: full?.options[0].choiceId, evidenceId: full?.evidence[0].evidenceId, receiptDigest: q.receiptDigest });
            if (p.ok) st = p.state;
          }
        }
        res.visitorChoicesRecorded = st.choices.length;
        pass = v.status === "CURRENT" && (v.visitor?.questions.length ?? 0) === 2 && v.visitor!.questions.every((q) => q.evidence.length >= 1 && q.options.length === 3) && st.choices.length === 2;
      }
    } else if (set.expect === "HOLD_OR_REJECT") {
      pass = e.status === "HOLD" || d.rejected.length > 0 && d.status === "HOLD";
    }
  } else res.accept = acc.code;
  res.pass = pass;
  if (!pass) failed++;
  results.push(res);
  console.log(`${set.setId} ${pass ? "PASS" : "FAIL"} status=${String(res.statusAfterReview ?? res.statusBeforeReview)} draft=${d.status} rejected=${d.rejected.length} tokens=${d.usage.promptTokens}/${d.usage.outputTokens} ${d.usage.ms}ms`);
}
const report = { evidenceVersion: "r22-live-eval-1", model, modelDigest: digest, endpoint: "http://127.0.0.1:11434 (local Ollama)",
  setsSha256: createHash("sha256").update(setsText).digest("hex"), at: new Date().toISOString(), passed: results.filter((r) => r.pass).length, total: results.length, results };
writeFileSync(join(OUT, "R22_LIVE_EVAL.json"), JSON.stringify(report, null, 2));
console.log(`live eval: ${report.passed}/${report.total} passed, model ${model} ${digest.slice(0, 12)}`);
process.exit(failed === 0 ? 0 : 1);
