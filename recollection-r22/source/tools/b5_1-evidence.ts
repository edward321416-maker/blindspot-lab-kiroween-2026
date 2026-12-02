// Writes reports/evidence/B5_1_INTEGRITY_EVIDENCE.json: the B5.1 adversarial scenarios and the B4 baseline check.
// Deterministic: no timestamps, no paths, no environment data. Run: node tools/b5_1-evidence.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../src/contract/jcs.ts";
import { ROOT } from "../tests/helpers/fixtures.ts";
import { B5_1_EVIDENCE_PATH, b51EvidenceText } from "../tests/helpers/b5_1-scenarios.ts";

const text = b51EvidenceText();
writeFileSync(join(ROOT, B5_1_EVIDENCE_PATH), text, "utf8");
const { summary, b4Baseline } = JSON.parse(text) as { summary: unknown; b4Baseline: { identical: boolean } };
console.log("B5.1 evidence", JSON.stringify(summary), "b4Identical", b4Baseline.identical, "fileSha256", sha256Hex(text));
