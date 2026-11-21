-- AlterTable
ALTER TABLE "File" ADD COLUMN     "changeStatus" TEXT NOT NULL DEFAULT 'NEW',
ADD COLUMN     "contentSha256" TEXT,
ADD COLUMN     "downloadError" TEXT,
ADD COLUMN     "downloadStatus" TEXT NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "downloadedAt" TIMESTAMP(3),
ADD COLUMN     "integrityStatus" TEXT,
ADD COLUMN     "storagePath" TEXT,
ALTER COLUMN "size" DROP NOT NULL,
ALTER COLUMN "fingerprint" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Scan" ADD COLUMN     "details" JSONB,
ADD COLUMN     "scanType" TEXT NOT NULL DEFAULT 'DISCOVERY';

-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "description" TEXT;
