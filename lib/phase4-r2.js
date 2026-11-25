import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";
import { analyzeScrambledCode, scrambledCodeEvidence } from "./phase4-y5.js";

// R2 — Scrambled code that also uses the wallet.
//
// A thin adapter over the accepted Y5 analysis. It does no parsing of its own:
// analyzeScrambledCode() decides whether the stored file is deliberately
// obfuscated (Condition A) and lists the same file's wallet use (Condition B).
// R2 raises a RED sign only when both hold for the same stored file, exactly
// where Y5 stays silent. Nothing is executed, decoded or evaluated.

const R2_CHECK = DANGER_CHECKS.find((check) => check.id === "R2");
const MAX_EVIDENCE_LENGTH = 300;
const MAX_FINDINGS_PER_FILE = 20;

function walletSummary(use) {
  const label = {
    "window.ethereum": use.detail,
    "wallet RPC method": `${use.detail} request`,
    "signing call": `signing call ${use.detail}`,
    "wallet library": `wallet library ${use.detail}`,
  }[use.kind] ?? `${use.kind} ${use.detail}`;
  return `${label} (line ${use.line}, column ${use.column})`;
}

// Fits "obfuscation; wallet use at line X, column Y" into the evidence limit
// by shortening the obfuscation summary first, so the wallet clue and the
// sign location are always kept whole.
function composeEvidence(summary, use, clue) {
  const tail = `; same file uses the wallet: ${walletSummary(use)} at line ${clue.line}, column ${clue.column}`;
  const room = MAX_EVIDENCE_LENGTH - tail.length;
  const head = summary.length > room ? `${summary.slice(0, Math.max(0, room - 1))}…` : summary;
  return `${head}${tail}`.slice(0, MAX_EVIDENCE_LENGTH);
}

export function detectR2({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("R2 requires a file path and decoded text content");
  }
  if (!R2_CHECK?.implemented || R2_CHECK.level !== "RED") {
    throw new Error("R2 is not registered as implemented");
  }
  const analysis = analyzeScrambledCode({ filePath, content });
  const findings = [];
  // Inherits the shared analysis limit signal (budget, sink cap, truncation).
  if (analysis.limitReached) findings.limitReached = true;
  if (!analysis.established || !analysis.hasWalletUse) return findings;
  // The wallet clue reported is the first one in the file; all are in the
  // analysis for anyone who needs the full list.
  const wallet = [...analysis.walletUse].sort((left, right) => left.offset - right.offset)[0];
  const seen = new Set();
  for (const { clue, summary } of scrambledCodeEvidence(analysis)) {
    const key = `${clue.line}:${clue.column}`;
    if (findings.length >= MAX_FINDINGS_PER_FILE) {
      findings.limitReached = true;
      break;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({
      checkId: "R2",
      level: "RED",
      filePath,
      line: clue.line,
      column: clue.column,
      evidence: composeEvidence(summary, wallet, clue),
    });
  }
  return findings.sort((left, right) => left.line - right.line || left.column - right.column);
}

export async function scanVerifiedSiteFilesForR2(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "R2",
    detector: detectR2,
  });
}
