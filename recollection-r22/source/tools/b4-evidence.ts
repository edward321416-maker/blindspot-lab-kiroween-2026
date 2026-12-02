// Writes reports/evidence/B4_INTEGRATION_EVIDENCE.json: one immutable record per F1/F2/F3 scenario.
// Deterministic: no timestamps, no paths, no environment data. Run: node tools/b4-evidence.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../src/contract/jcs.ts";
import { ROOT } from "../tests/helpers/fixtures.ts";
import { EVIDENCE_PATH, evidenceText } from "../tests/helpers/integration-scenarios.ts";

const text = evidenceText();
writeFileSync(join(ROOT, EVIDENCE_PATH), text, "utf8");
const { summary, recordsSha256 } = JSON.parse(text) as { summary: unknown; recordsSha256: string };
console.log("B4 evidence", JSON.stringify(summary), "recordsSha256", recordsSha256, "fileSha256", sha256Hex(text));
