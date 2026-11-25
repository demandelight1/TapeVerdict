-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "autoColour" "SiteColour",
ADD COLUMN     "inventoryStatus" TEXT,
ADD COLUMN     "overrideColour" "SiteColour",
ADD COLUMN     "reportFacts" JSONB;

-- AlterTable
ALTER TABLE "Sign" ADD COLUMN     "contentSha256" TEXT;

-- CreateTable
CREATE TABLE "FileCheckRun" (
    "id" SERIAL NOT NULL,
    "siteId" INTEGER NOT NULL,
    "fileId" INTEGER NOT NULL,
    "checkId" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "findingCount" INTEGER NOT NULL DEFAULT 0,
    "detail" TEXT,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FileCheckRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FileCheckRun_siteId_idx" ON "FileCheckRun"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "FileCheckRun_fileId_checkId_key" ON "FileCheckRun"("fileId", "checkId");

-- AddForeignKey
ALTER TABLE "FileCheckRun" ADD CONSTRAINT "FileCheckRun_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileCheckRun" ADD CONSTRAINT "FileCheckRun_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;
