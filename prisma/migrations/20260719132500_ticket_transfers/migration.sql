-- AlterTable
ALTER TABLE "Event"
ADD COLUMN "ticketTransfersEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "ticketTransferCutoffAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Registration"
ADD COLUMN "transferTokenHash" TEXT,
ADD COLUMN "transferTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN "transferLinkSentAt" TIMESTAMP(3),
ADD COLUMN "transferredAt" TIMESTAMP(3),
ADD COLUMN "transferCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "Registration_transferTokenHash_key" ON "Registration"("transferTokenHash");
