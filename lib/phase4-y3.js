import { detectY3 } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";

export async function scanVerifiedSiteFilesForY3({
  siteRecord,
  prisma,
  projectRoot,
  rpcUrls,
}) {
  return scanVerifiedSiteFilesForCheck({
    siteRecord,
    prisma,
    projectRoot,
    checkId: "Y3",
    detector: detectY3,
    detectorOptions: { rpcUrls, siteAddress: siteRecord?.address },
  });
}
