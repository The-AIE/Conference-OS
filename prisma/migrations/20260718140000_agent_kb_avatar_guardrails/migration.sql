-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "agentAvatarUrl" TEXT;

-- AlterTable
ALTER TABLE "SupportChat" ADD COLUMN     "flagged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "flagReason" TEXT;

-- AlterTable
ALTER TABLE "FaqItem" ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
