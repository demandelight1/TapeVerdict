import { readFile } from "node:fs/promises";
import { detectY3 } from "./phase4-checks.js";
import { resolveStoredFilePath, sha256 } from "./phase3-files.js";

const VERIFIED_STATUSES = new Set(["DOWNLOADED_VERIFIED", "UNCHANGED_VERIFIED"]);
const SCANNABLE_EXTENSIONS = /\.(?:html?|css|js|mjs|cjs|json|webmanifest|svg)$/i;

export async function scanVerifiedSiteFilesForY3({
  siteRecord,
  prisma,
  projectRoot,
  rpcUrls,
}) {
  if (!siteRecord || !Number.isSafeInteger(siteRecord.id) || !Array.isArray(siteRecord.files)) {
    throw new TypeError("Y3 scan requires a Site record with its File records");
  }
  const scanned = [];

  for (const file of siteRecord.files) {
    if (file.changeStatus === "REMOVED" || !SCANNABLE_EXTENSIONS.test(file.path)) continue;
    if (
      !VERIFIED_STATUSES.has(file.downloadStatus) ||
      file.integrityStatus !== "VERIFIED" ||
      !file.fingerprint ||
      !file.storagePath
    ) {
      scanned.push({ fileId: file.id, path: file.path, skipped: "NOT_VERIFIED" });
      continue;
    }

    const storagePath = resolveStoredFilePath(projectRoot, siteRecord.id, file.path, file.storagePath);
    if (!storagePath) {
      scanned.push({ fileId: file.id, path: file.path, skipped: "INVALID_STORAGE_PATH" });
      continue;
    }
    const bytes = await readFile(storagePath);
    if (
      bytes.length !== file.size ||
      sha256(bytes) !== file.fingerprint.toLowerCase() ||
      sha256(bytes) !== file.contentSha256?.toLowerCase()
    ) {
      scanned.push({ fileId: file.id, path: file.path, skipped: "STORED_CONTENT_INTEGRITY_FAILED" });
      continue;
    }

    const findings = detectY3({
      filePath: file.path,
      content: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      rpcUrls,
      siteAddress: siteRecord.address,
    });
    const signRows = findings.map((finding) => ({
      siteId: siteRecord.id,
      fileId: file.id,
      checkId: finding.checkId,
      level: finding.level,
      shortEvidence: `${finding.filePath}:${finding.line}:${finding.column} ${finding.evidence}`,
    }));

    await prisma.$transaction(async (transaction) => {
      await transaction.sign.deleteMany({
        where: { fileId: file.id, checkId: "Y3" },
      });
      if (signRows.length) {
        await transaction.sign.createMany({ data: signRows });
      }
    });
    scanned.push({ fileId: file.id, path: file.path, findings });
  }

  return {
    siteId: siteRecord.id,
    address: siteRecord.address,
    filesScanned: scanned.filter((result) => !result.skipped).length,
    filesSkipped: scanned.filter((result) => result.skipped).length,
    findings: scanned.flatMap((result) => result.findings ?? []),
    files: scanned,
  };
}
