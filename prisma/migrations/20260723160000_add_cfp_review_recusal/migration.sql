-- Additive: per-submission COI self-recusal for CFP reviewers (issue #445).
-- Active when clearedAt IS NULL. Unique per (submission, reviewer).

-- CreateTable
CREATE TABLE "CfpReviewRecusal" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "reviewerClerkId" TEXT NOT NULL,
    "reason" TEXT,
    "recusedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMP(3),
    "clearedByClerkId" TEXT,
    "clearNote" TEXT,

    CONSTRAINT "CfpReviewRecusal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CfpReviewRecusal_submissionId_idx" ON "CfpReviewRecusal"("submissionId");

-- CreateIndex
CREATE INDEX "CfpReviewRecusal_reviewerClerkId_idx" ON "CfpReviewRecusal"("reviewerClerkId");

-- CreateIndex
CREATE UNIQUE INDEX "CfpReviewRecusal_submissionId_reviewerClerkId_key" ON "CfpReviewRecusal"("submissionId", "reviewerClerkId");

-- AddForeignKey
ALTER TABLE "CfpReviewRecusal" ADD CONSTRAINT "CfpReviewRecusal_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "CfpSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
