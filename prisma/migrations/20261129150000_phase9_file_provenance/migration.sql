-- Phase 9 (R-13a, stage S3): per-file payload-graph provenance.
-- Additive and nullable: no existing row or column changes, and no data is
-- backfilled; every existing row reads NULL until a scan rebuilds it.
-- Reverse (if ever needed): ALTER TABLE "File" DROP COLUMN "provenance";
-- AlterTable
ALTER TABLE "File" ADD COLUMN     "provenance" JSONB;
