// R1 static judge build (staging only; ADR-0013 draft). Zero dependencies. Turns the unchanged engine in src/ into
// browser ES modules and writes a static, server-less copy of /demo to an output directory:
// - every src/**/*.ts file goes through Node's own `module.stripTypeScriptTypes` (strip mode: type syntax becomes
//   whitespace, nothing else moves), then only import specifiers are rewritten (`.ts` -> `.js`, and the one
//   `node:crypto` import -> static/node-crypto.js). The build refuses any other `node:` import or a leftover `.ts`.
// - the unchanged viewer/demo-render.js, viewer/render.js and their CSS are copied as they are.
// - only the trusted fixtures that tools/local-viewer/server.ts would read are copied, with the two frozen manifests
//   that the browser re-checks before it uses any of them.
// - BUILD_MANIFEST.json records the SHA-256 of every output file.
// It never writes inside the repository unless told to, and never touches reports/.
// Run: node tools/static-build/build.ts --out <dir>
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const D2V0_MANIFEST = "reports/evidence/D2_V0_CASES_FROZEN_MANIFEST.json";
export const CASES_MANIFEST = "reports/evidence/D2_V1B_CASES_FROZEN_MANIFEST.json";
const VIEWER_FILES = ["viewer/demo-render.js", "viewer/render.js", "viewer/style.css", "viewer/demo.css"];
const STATIC_FILES = ["index.html", "static-app.js", "static-host.js", "node-crypto.js", "node-shims.js", "static.css"];
const sha256 = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
const posix = (p: string): string => p.split(sep).join("/");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])).sort();
}

/** Strip the types of one engine file and rewrite its import specifiers. Throws on anything the browser cannot load. */
export function transformEngineFile(code: string, relFromSrc: string): string {
  const stripped = stripTypeScriptTypes(code, { mode: "strip" });
  const depth = relFromSrc.split("/").length - 1;
  const toCrypto = `${"../".repeat(depth + 2)}node-crypto.js`;
  const out = stripped.replace(/(from\s+|import\s+)"([^"]+)"/g, (m, kw: string, spec: string) => {
    if (spec === "node:crypto") return `${kw}"${toCrypto}"`;
    if (spec.startsWith("node:")) throw new Error(`static build: ${relFromSrc} imports ${spec}`);
    if (!spec.startsWith("./") && !spec.startsWith("../")) throw new Error(`static build: ${relFromSrc} imports bare ${spec}`);
    if (!spec.endsWith(".ts")) throw new Error(`static build: ${relFromSrc} imports ${spec} without .ts`);
    return `${kw}"${spec.slice(0, -3)}.js"`;
  });
  if (/from\s+"[^"]+\.ts"/.test(out) || /"node:(?!crypto)/.test(out)) throw new Error(`static build: ${relFromSrc} still has a .ts or node: import`);
  return out;
}

/** The trusted fixture paths the local server reads (D2-V0 catalog and every demo case), as repository-relative paths. */
export function trustedInputs(root: string): string[] {
  const scen = JSON.parse(readFileSync(join(root, "viewer/scenarios.json"), "utf8"));
  const cases = JSON.parse(readFileSync(join(root, "viewer/demo-cases.json"), "utf8"));
  const set = new Set<string>([D2V0_MANIFEST, CASES_MANIFEST, "viewer/scenarios.json", "viewer/demo-cases.json", scen.fixtures.snapshot, scen.fixtures.register,
    ...Object.values(scen.fixtures.specs as Record<string, string>)]);
  for (const c of cases.cases) for (const rel of Object.values(c.fixtures as Record<string, string>)) set.add(rel);
  for (const rel of set) if (rel.includes("..") || rel.startsWith("/") || rel.includes("\\")) throw new Error(`static build: unsafe fixture path ${rel}`);
  return [...set].sort();
}

export function build(out: string, root: string = REPO_ROOT): { files: Record<string, string> } {
  const target = resolve(out);
  if (target === resolve(root) || target.startsWith(resolve(root, "reports"))) throw new Error("static build: refusing to write into the repository root or reports/");
  rmSync(target, { recursive: true, force: true });
  const files: Record<string, string> = {};
  const put = (rel: string, data: string | Buffer): void => {
    const p = join(target, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, data);
    files[rel] = sha256(typeof data === "string" ? Buffer.from(data, "utf8") : data);
  };
  const srcRoot = join(root, "src");
  for (const f of walk(srcRoot).filter((x) => x.endsWith(".ts"))) {
    const rel = posix(relative(srcRoot, f));
    put(`engine/src/${rel.slice(0, -3)}.js`, transformEngineFile(readFileSync(f, "utf8"), rel));
  }
  for (const rel of VIEWER_FILES) put(rel, readFileSync(join(root, rel)));
  for (const name of STATIC_FILES) put(name, readFileSync(join(root, "static", name)));
  for (const rel of trustedInputs(root)) put(`data/${rel}`, readFileSync(join(root, rel)));
  const manifest = { buildVersion: "r1-static-0.1", note: "Static judge build of the unchanged engine. Generated; do not edit.", files };
  writeFileSync(join(target, "BUILD_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { files };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--out");
  if (i < 0 || process.argv[i + 1] === undefined) {
    console.log("usage: node tools/static-build/build.ts --out <dir>");
    process.exit(2);
  }
  const r = build(process.argv[i + 1]);
  console.log(`static build: ${Object.keys(r.files).length} files -> ${resolve(process.argv[i + 1])}`);
}
