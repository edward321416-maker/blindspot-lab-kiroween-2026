// D2-V1B test helpers: the fictional EXH-11 / ACC-24 museum case, its protected text and small HTTP/SSE utilities.
import { request } from "node:http";
import { raw } from "./d2_v0-http.ts";
import type { Reply } from "./d2_v0-http.ts";
import { demoPost } from "./d2_v1a-steps.ts";

export const MUSEUM = "exh-acc-museum";
export const ARC = "arc-archive-detective";
/** ACC-24 record content (title and both evidence sentences) and the two values its accession status can take. */
export const ACC_TEXT = ["ACC-24 Accession Register Entry (fictional)",
  "A fictional accession register entry that records object OBJ-7731 as accessioned in 1935.", "It does not mention any exhibition."];
export const ACC_VALUES = ["ACCESSIONED", "LOAN_ONLY"];
/** EXH-11 record content shown by B5.2 while the case is reviewed. */
export const EXH_TEXT = ["EXH-11 Lantern Gallery Exhibition Plan (fictional)",
  "A fictional planning memo that proposes showing object OBJ-7731 in a lantern exhibition in 1932."];
/** The untrusted draft spec's research-task strings; they must never reach a browser. */
export const DRAFT_STRINGS = ["Does the plan record that the lantern exhibition actually opened?", "Does the plan show that the museum owned object OBJ-7731?",
  "Exhibition opening notice", "Gallery visitor book"];
export const FORBIDDEN = ["정답입니다", "오답입니다", "역사적으로 사실입니다", "CORRECT", "INCORRECT", "\"approved\":true", "\"humanReviewed\":true",
  "\"publishable\":true", "\"historicalTruthVerified\":true"];

export function client(port: number, token: string) {
  const page = (path: string): Promise<Reply> => raw(port, { path, headers: { Host: `127.0.0.1:${port}` } });
  const post = (body: Record<string, unknown>, headers: Record<string, string | null> = {}) => demoPost(port, token, JSON.stringify(body), headers);
  const demo = async (action: string, extra: Record<string, unknown> = {}): Promise<Record<string, any>> => {
    const r = await post({ action, ...extra });
    if (r.status !== 200) throw new Error(`${action} answered ${r.status} ${r.text.slice(0, 200)}`);
    return r.json as Record<string, any>;
  };
  const review = async (): Promise<Record<string, any>> => {
    const s = await demo("STATE");
    return demo("DEMO_MARK_REVIEWED", { draftsDigest: s.draftsDigest });
  };
  return { page, post, demo, review };
}

/** Opens GET /api/events and collects every data message until close() is called. */
export function stream(port: number, path = "/api/events"): Promise<{ messages: any[]; status: number; close(): void; next(n: number, ms?: number): Promise<boolean> }> {
  return new Promise((ok, fail) => {
    const messages: any[] = [];
    const req = request({ host: "127.0.0.1", port, path, setHost: false, agent: false, headers: { Host: `127.0.0.1:${port}`, Accept: "text/event-stream" } }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        buf += c;
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of chunk.split("\n")) if (line.startsWith("data: ")) messages.push(JSON.parse(line.slice(6)));
        }
      });
      ok({
        messages, status: res.statusCode ?? 0, close: () => req.destroy(),
        next: async (n: number, ms = 2000) => {
          for (let t = 0; t < ms; t += 10) {
            if (messages.length >= n) return true;
            await new Promise((r) => setTimeout(r, 10));
          }
          return messages.length >= n;
        },
      });
    });
    req.on("error", (e) => fail(e));
    req.end();
  });
}

export function excludes(where: string, text: string, list: string[]): string[] {
  return list.filter((s) => text.includes(s)).map((s) => `${where} contains ${s}`);
}
