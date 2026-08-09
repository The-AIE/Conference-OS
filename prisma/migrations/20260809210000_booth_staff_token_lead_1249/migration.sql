-- #1249 F-39: BoothStaffToken + Lead for lead-capture authentication.
-- Additive only: new enum + two tables + indexes. No changes to existing columns.

-- CreateEnum
CREATE TYPE "LeadSource" AS ENUM ('BOOTH_SCAN', 'VIRTUAL_BOOTH');

-- CreateTable
CREATE TABLE "BoothStaffToken" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "deviceFingerprint" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedByUserId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "BoothStaffToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "source" "LeadSource" NOT NULL,
    "capturedByTokenId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "companyName" TEXT,
    "jobTitle" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BoothStaffToken_tokenHash_key" ON "BoothStaffToken"("tokenHash");

-- CreateIndex
CREATE INDEX "BoothStaffToken_eventSponsorId_idx" ON "BoothStaffToken"("eventSponsorId");

-- CreateIndex
CREATE INDEX "BoothStaffToken_expiresAt_idx" ON "BoothStaffToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_capturedByTokenId_idempotencyKey_key" ON "Lead"("capturedByTokenId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "Lead_eventSponsorId_idx" ON "Lead"("eventSponsorId");

-- CreateIndex
CREATE INDEX "Lead_capturedAt_idx" ON "Lead"("capturedAt");

-- CreateIndex
CREATE INDEX "Lead_source_idx" ON "Lead"("source");

-- AddForeignKey
ALTER TABLE "BoothStaffToken" ADD CONSTRAINT "BoothStaffToken_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_capturedByTokenId_fkey" FOREIGN KEY ("capturedByTokenId") REFERENCES "BoothStaffToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;
