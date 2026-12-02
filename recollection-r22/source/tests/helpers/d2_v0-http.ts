// D2-V0 test client: raw node:http requests to the loopback viewer, so paths and headers are sent exactly as written.
import { request } from "node:http";
import { readJson } from "./fixtures.ts";

export interface Reply { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: unknown }

export const CASES = readJson("tests/fixtures/d2_v0/D2_V0_CASES.json") as {
  api: { csp: string; csrfHeader: string; maxBodyBytes: number; status: Record<string, number> };
  ui: Record<string, unknown>;
  cases: { id: string; expect: Record<string, unknown> }[];
};
export const expectOf = (id: string): Record<string, unknown> => (CASES.cases.find((c) => c.id === id) as { expect: Record<string, unknown> }).expect;

export function raw(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<Reply> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path ?? "/", headers: options.headers ?? {}, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        ok({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on("error", fail);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/** The per-process CSRF token, read from the served HTML shell exactly as the browser does. */
export async function tokenOf(port: number): Promise<string> {
  const r = await raw(port, { headers: { Host: `127.0.0.1:${port}` } });
  const m = /<meta name="d2-csrf" content="([0-9a-f]{64})">/.exec(r.text);
  if (m === null) throw new Error("no CSRF meta in shell");
  return m[1];
}

/** A well-formed preview request from the page itself; `override` replaces or removes (null) single headers. */
export function preview(port: number, token: string, body: string, override: Record<string, string | null> = {}): Promise<Reply> {
  const headers: Record<string, string> = {
    Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json", "X-ReCollection-CSRF": token,
  };
  for (const [k, v] of Object.entries(override)) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  return raw(port, { method: "POST", path: "/api/preview", headers, body });
}
