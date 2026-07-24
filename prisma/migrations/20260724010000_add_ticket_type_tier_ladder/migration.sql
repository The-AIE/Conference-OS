-- #198: sequential ticket ladders on TicketType (additive).
-- CreateEnum
CREATE TYPE "TierProgressionRule" AS ENUM ('SOLD_OUT', 'SOLD_OUT_OR_EXPIRED');

-- AlterTable
ALTER TABLE "TicketType" ADD COLUMN "tierGroup" TEXT;
ALTER TABLE "TicketType" ADD COLUMN "tierOrder" INTEGER;
ALTER TABLE "TicketType" ADD COLUMN "tierProgressionRule" "TierProgressionRule";

-- CreateIndex
CREATE INDEX "TicketType_eventId_tierGroup_tierOrder_idx" ON "TicketType"("eventId", "tierGroup", "tierOrder");
