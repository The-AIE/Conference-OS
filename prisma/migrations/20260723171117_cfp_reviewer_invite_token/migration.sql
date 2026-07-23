-- AlterTable: CFP external reviewer magic-link invite fields (#448)
ALTER TABLE "CfpReviewer" ADD COLUMN "inviteTokenJti" TEXT,
ADD COLUMN "inviteTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN "inviteTokenUsedAt" TIMESTAMP(3),
ADD COLUMN "inviteSentAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "CfpReviewer_inviteTokenJti_key" ON "CfpReviewer"("inviteTokenJti");
