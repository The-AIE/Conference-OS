-- #1745 Cross-event Sponsors inbox: organization-level default event
-- (distinct from featuredEventId) plus fail-closed UnroutedInboundEmail
-- holding rows. Additive only — no existing column, type, or constraint
-- is renamed, dropped, or reformatted.

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "sponsorshipInboxEventId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Organization_sponsorshipInboxEventId_key" ON "Organization"("sponsorshipInboxEventId");

-- AddForeignKey
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_sponsorshipInboxEventId_fkey" FOREIGN KEY ("sponsorshipInboxEventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "UnroutedInboundEmail" (
    "id" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedCaseId" TEXT,

    CONSTRAINT "UnroutedInboundEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UnroutedInboundEmail_messageId_key" ON "UnroutedInboundEmail"("messageId");

-- CreateIndex
CREATE INDEX "UnroutedInboundEmail_resolvedAt_idx" ON "UnroutedInboundEmail"("resolvedAt");

-- CreateIndex
CREATE INDEX "UnroutedInboundEmail_createdAt_idx" ON "UnroutedInboundEmail"("createdAt");
