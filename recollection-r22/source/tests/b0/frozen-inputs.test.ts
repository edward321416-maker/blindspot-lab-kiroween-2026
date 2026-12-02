// B0 guard: frozen requirements, design and oracle must not change silently; repository stays dependency-free and synthetic-only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readJson = (rel: string): unknown => JSON.parse(readFileSync(join(root, rel), "utf8"));

test("B0 frozen inputs match the manifest", () => {
  const manifest = readJson("reports/evidence/B0_FROZEN_MANIFEST.json") as { files: Record<string, string> };
  const entries = Object.entries(manifest.files);
  assert.ok(entries.length >= 9, "manifest lists the frozen files");
  for (const [rel, expected] of entries) {
    const actual = createHash("sha256").update(readFileSync(join(root, rel))).digest("hex");
    assert.equal(actual, expected, rel);
  }
});

test("repository has zero npm dependencies", () => {
  const pkg = readJson("package.json") as Record<string, unknown>;
  for (const key of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    assert.equal(pkg[key], undefined, key);
  }
  assert.equal(existsSync(join(root, "node_modules")), false, "node_modules must not exist");
});

test("snapshot fixtures are synthetic only", () => {
  const snap = readJson("tests/fixtures/snapshots/synthetic-v1.json") as { assets: { provider: string; canonicalUrl: string }[] };
  assert.ok(snap.assets.length > 0);
  for (const a of snap.assets) {
    assert.equal(a.provider, "SYNTHETIC_FIXTURE");
    assert.ok(a.canonicalUrl.startsWith("urn:recollection:synthetic:"), a.canonicalUrl);
  }
});
