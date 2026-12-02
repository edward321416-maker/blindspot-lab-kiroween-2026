// R2.2 authoring adapter: one generation = provider call + deterministic grounding. Provider errors never become drafts.
import { groundDraft, sourceSetSha256 } from "./grounding.ts";
import { PROMPT_VERSION } from "./provider.ts";
import type { GeneratorProvider } from "./provider.ts";
import type { GeneratedDraftV1, SourceRecord } from "./contract.ts";

export type GenerateOutcome = { ok: true; draft: GeneratedDraftV1; raw: string; sourceSetSha256: string } | { ok: false; code: string; detail: string };

export async function generateDraft(provider: GeneratorProvider, records: SourceRecord[], language: "ko" | "en", signal?: AbortSignal): Promise<GenerateOutcome> {
  const sourceSet = sourceSetSha256(records);
  let res;
  try {
    res = await provider.generate({ records, language }, signal);
  } catch (e) {
    return { ok: false, code: "PROVIDER_ERROR", detail: e instanceof Error ? e.message.slice(0, 200) : "error" };
  }
  const draft = groundDraft({ records, raw: res.raw, provider: res.provider, usage: res.usage,
    request: { promptVersion: PROMPT_VERSION, promptSha256: res.promptSha256, sourceSetSha256: sourceSet, options: res.options } });
  return { ok: true, draft, raw: res.raw, sourceSetSha256: sourceSet };
}
