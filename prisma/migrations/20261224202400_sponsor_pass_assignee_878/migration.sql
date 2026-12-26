-- AlterTable
ALTER TABLE "SponsorCompTicket" ADD COLUMN     "assigneeEmail" TEXT,
ADD COLUMN     "assigneeName" TEXT,
ADD COLUMN     "lastSentAt" TIMESTAMP(3);
