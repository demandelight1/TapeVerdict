import { readFileSync } from "node:fs";
import path from "node:path";
import { baselineDigest, DEFAULT_ROOT, PROCESSOR_BASELINE_FILE } from "../lib/phase2-trust.js";

// `npm run processors:digest`: prints the canonical Keccak-256 digest of
// config/processor-baseline.json (every field except `integrity`) and nothing
// else. Read-only.

try {
  const baseline = JSON.parse(readFileSync(path.join(DEFAULT_ROOT, PROCESSOR_BASELINE_FILE), "utf8"));
  console.log(baselineDigest(baseline));
} catch (error) {
  console.error(`Cannot compute the digest: ${error.message}`);
  process.exitCode = 1;
}
