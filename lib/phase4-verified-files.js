import { readFile } from "node:fs/promises";
import { resolveStoredFilePath, sha256 } from "./phase3-files.js";

const VERIFIED_STATUSES = new Set(["DOWNLOADED_VERIFIED", "UNCHANGED_VERIFIED"]);
const SCANNABLE_EXTENSIONS = /\.(?:html?|css|js|mjs|cjs|json|webmanifest|svg)$/i;

async function readVerifiedContent(siteRecord, file, projectRoot) {
  if (
    file.changeStatus === "REMOVED" ||
    !VERIFIED_STATUSES.has(file.downloadStatus) ||
    file.integrityStatus !== "VERIFIED" ||
    !file.fingerprint ||
    !file.storagePath
  ) return null;

  const storagePath = resolveStoredFilePath(projectRoot, siteRecord.id, file.path, file.storagePath);
  if (!storagePath) return null;
  let bytes;
  try {
    bytes = await readFile(storagePath);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (
    bytes.length !== file.size ||
    sha256(bytes) !== file.fingerprint.toLowerCase() ||
    sha256(bytes) !== file.contentSha256?.toLowerCase()
  ) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export async function scanVerifiedSiteFilesForCheck({
  siteRecord,
  prisma,
  projectRoot,
  checkId,
  detector,
  detectorOptions = {},
}) {
  if (!siteRecord || !Number.isSafeInteger(siteRecord.id) || !Array.isArray(siteRecord.files)) {
    throw new TypeError(`${checkId} scan requires a Site record with its File records`);
  }
  if (typeof detector !== "function" || typeof checkId !== "string" || !checkId) {
    throw new TypeError("A check ID and detector are required to scan verified Site files");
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
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    const findings = await detector({
      filePath: file.path,
      content,
      ...detectorOptions,
      readVerifiedFile: async (targetPath) => {
        const relatedFile = siteRecord.files.find((candidate) =>
          candidate.path === targetPath && /\.css$/i.test(candidate.path));
        if (!relatedFile) return null;
        return readVerifiedContent(siteRecord, relatedFile, projectRoot);
      },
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
        where: { fileId: file.id, checkId },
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
