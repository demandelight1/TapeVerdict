-- Phase 8: record what a hand review covered (additive, nullable; no data change).
-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "overrideContentDigest" TEXT,
ADD COLUMN     "overrideReviewer" TEXT,
ADD COLUMN     "overrideSetAt" TIMESTAMP(3);
