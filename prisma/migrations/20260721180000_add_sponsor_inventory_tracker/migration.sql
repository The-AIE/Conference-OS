-- CreateEnum
CREATE TYPE "SponsorInventoryItemKind" AS ENUM ('TIER', 'ADDON');

-- AlterTable
-- Nullable to satisfy the additive-only schema guard (scripts/schema-diff-guard.mjs).
-- null/false = hide public prospectus availability; true = show X of Y / Sold out.
-- Default false matches the Prisma schema's @default(false).
ALTER TABLE "Event" ADD COLUMN "showProspectusAvailability" BOOLEAN DEFAULT false;

-- CreateTable
CREATE TABLE "SponsorInventoryCommitment" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "itemKind" "SponsorInventoryItemKind" NOT NULL,
    "itemId" TEXT NOT NULL,
    "committed" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "SponsorInventoryCommitment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SponsorInventoryCommitment_eventId_idx" ON "SponsorInventoryCommitment"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorInventoryCommitment_eventId_itemKind_itemId_key" ON "SponsorInventoryCommitment"("eventId", "itemKind", "itemId");

-- AddForeignKey
ALTER TABLE "SponsorInventoryCommitment" ADD CONSTRAINT "SponsorInventoryCommitment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
