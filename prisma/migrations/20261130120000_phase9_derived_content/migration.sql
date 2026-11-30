-- Phase 9 (R-13b, stage S4): inspection results for derived content (decompressed
-- payloads and TapePack entries). Additive only: two new tables and one nullable
-- Sign column. No existing row, column, constraint or index changes; every existing
-- sign keeps derivedContentId NULL (its ordinary meaning).
-- Sign has no unique constraint (only Sign_siteId_level_idx), so ordinary sign
-- uniqueness is unaffected; duplicates are prevented by the delete-then-create
-- replacement path, keyed by derivedContentId for derived signs.
-- Reverse (if ever needed):
--   ALTER TABLE "Sign" DROP CONSTRAINT "Sign_derivedContentId_fkey";
--   DROP INDEX "Sign_derivedContentId_idx";
--   ALTER TABLE "Sign" DROP COLUMN "derivedContentId";
--   DROP TABLE "DerivedCheckRun";
--   DROP TABLE "DerivedContent";
-- AlterTable
ALTER TABLE "Sign" ADD COLUMN     "derivedContentId" INTEGER;

-- CreateTable
CREATE TABLE "DerivedContent" (
    "id" SERIAL NOT NULL,
    "siteId" INTEGER NOT NULL,
    "fileId" INTEGER NOT NULL,
    "fileFingerprint" TEXT NOT NULL,
    "logicalPath" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "derivedSha256" TEXT NOT NULL,
    "derivedBytes" INTEGER NOT NULL,
    "derivation" TEXT NOT NULL,
    "verificationBasis" TEXT NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "inspectionStatus" TEXT NOT NULL,
    "inspectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provenance" JSONB,
    "walletEvidence" JSONB,
    "outsideReferences" JSONB,

    CONSTRAINT "DerivedContent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DerivedCheckRun" (
    "id" SERIAL NOT NULL,
    "derivedContentId" INTEGER NOT NULL,
    "checkId" TEXT NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "findingCount" INTEGER NOT NULL DEFAULT 0,
    "detail" JSONB,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DerivedCheckRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DerivedContent_siteId_idx" ON "DerivedContent"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "DerivedContent_fileId_fileFingerprint_logicalPath_format_de_key" ON "DerivedContent"("fileId", "fileFingerprint", "logicalPath", "format", "derivedSha256");

-- CreateIndex
CREATE UNIQUE INDEX "DerivedCheckRun_derivedContentId_checkId_rulesetVersion_key" ON "DerivedCheckRun"("derivedContentId", "checkId", "rulesetVersion");

-- CreateIndex
CREATE INDEX "Sign_derivedContentId_idx" ON "Sign"("derivedContentId");

-- AddForeignKey
ALTER TABLE "Sign" ADD CONSTRAINT "Sign_derivedContentId_fkey" FOREIGN KEY ("derivedContentId") REFERENCES "DerivedContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedContent" ADD CONSTRAINT "DerivedContent_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedContent" ADD CONSTRAINT "DerivedContent_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedCheckRun" ADD CONSTRAINT "DerivedCheckRun_derivedContentId_fkey" FOREIGN KEY ("derivedContentId") REFERENCES "DerivedContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
