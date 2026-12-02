// Writes reports/evidence/B5_2_OUTPUT_POLICY_EVIDENCE.json: the 32 frozen B5.2 cases, the two-record DEMO_SIMULATION
// and the genuine B1->B4->B5.2 route. Deterministic: no timestamps, no paths, no environment data.
// Run: node tools/b5_2-evidence.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../src/contract/jcs.ts";
import { ROOT } from "../tests/helpers/fixtures.ts";
import { B5_2_EVIDENCE_PATH, b52EvidenceText } from "../tests/helpers/b5_2-evidence.ts";

const text = b52EvidenceText();
writeFileSync(join(ROOT, B5_2_EVIDENCE_PATH), text, "utf8");
const { summary, route } = JSON.parse(text) as { summary: unknown; route: { consistent: boolean } };
console.log("B5.2 evidence", JSON.stringify(summary), "routeConsistent", route.consistent, "fileSha256", sha256Hex(text));
