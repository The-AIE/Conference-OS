-- #1352 SpeakerApplicant person-level identity across CFP years.
-- Additive only: new table + nullable CfpSubmission.applicantId + indexes/FKs.
-- No DML. Data backfill (applicants + accepted-submission sessionId) lives in
-- scripts/backfill-speaker-applicant.ts because INSERT/UPDATE in migration SQL
-- is classified non-additive by migration-lint / schema-diff-guard.

-- CreateTable
CREATE TABLE "SpeakerApplicant" (
    "id" TEXT NOT NULL,
    "emailNorm" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "organization" TEXT,
    "jobTitle" TEXT,
    "linkedinUrl" TEXT,
    "mergedIntoId" TEXT,
    "outreachOptIn" BOOLEAN NOT NULL DEFAULT false,
    "disposition" TEXT,
    "notes" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SpeakerApplicant_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "CfpSubmission" ADD COLUMN "applicantId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "SpeakerApplicant_emailNorm_key" ON "SpeakerApplicant"("emailNorm");

-- CreateIndex
CREATE INDEX "SpeakerApplicant_mergedIntoId_idx" ON "SpeakerApplicant"("mergedIntoId");

-- CreateIndex
CREATE INDEX "CfpSubmission_applicantId_idx" ON "CfpSubmission"("applicantId");

-- AddForeignKey
ALTER TABLE "SpeakerApplicant" ADD CONSTRAINT "SpeakerApplicant_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "SpeakerApplicant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CfpSubmission" ADD CONSTRAINT "CfpSubmission_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "SpeakerApplicant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
