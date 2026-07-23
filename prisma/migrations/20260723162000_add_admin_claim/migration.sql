-- CreateTable
-- #506: singleton first-run admin claim marker (unique claimKey = atomic CAS)
CREATE TABLE "AdminClaim" (
    "id" TEXT NOT NULL,
    "claimKey" TEXT NOT NULL DEFAULT 'admin',
    "claimedByClerkId" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminClaim_claimKey_key" ON "AdminClaim"("claimKey");

-- CreateIndex
CREATE INDEX "AdminClaim_claimedByClerkId_idx" ON "AdminClaim"("claimedByClerkId");
