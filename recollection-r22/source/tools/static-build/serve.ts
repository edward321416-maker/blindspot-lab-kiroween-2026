// Minimal local static file server for the judge build (zero dependencies). GET only, files under one directory only,
// bound to 127.0.0.1 on an ephemeral port. It adds no-store, nosniff and frame-deny headers; the page's own CSP meta
// applies as on any static host. For local trial runs only; it is not a hosting setup.
// Run: node tools/static-build/serve.ts <dir>     (Ctrl+C to stop)
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, normalize, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
};
const dirArg = process.argv[2];
if (dirArg === undefined || !existsSync(dirArg) || !statSync(dirArg).isDirectory()) {
  console.log("usage: node tools/static-build/serve.ts <static build directory>");
  process.exit(2);
}
const root = resolve(dirArg);
const server = createServer((req, res) => {
  const send = (status: number, body: Buffer | string, type = "text/plain; charset=utf-8") => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" });
    res.end(body);
  };
  if (req.method !== "GET") return send(405, "method not allowed");
  let path: string;
  try {
    path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  } catch {
    return send(400, "bad path");
  }
  const file = resolve(root, normalize(path === "/" ? "index.html" : path.slice(1)));
  if (file !== root && !file.startsWith(root + sep)) return send(404, "not found");
  if (!existsSync(file) || !statSync(file).isFile()) return send(404, "not found");
  return send(200, readFileSync(file), TYPES[extname(file)] ?? "application/octet-stream");
});
server.listen(0, "127.0.0.1", () => {
  const a = server.address();
  if (a === null || typeof a === "string") throw new Error("no address");
  console.log(`Re:Collection judge build (local only): http://127.0.0.1:${a.port}/`);
  console.log("Press Ctrl+C to stop.");
});
process.once("SIGINT", () => server.close(() => process.exit(0)));
