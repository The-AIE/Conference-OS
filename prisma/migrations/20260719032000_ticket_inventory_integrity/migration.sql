-- Additive CI/future-environment migration for issue #98.
-- Production remains on the guarded db-push path documented in DEPLOYMENT.md;
-- do not run prisma migrate deploy there until issue #89 is resolved.

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN "inventoryExpiresAt" TIMESTAMP(3),
ADD COLUMN "stripeCheckoutSessionId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Registration_stripeCheckoutSessionId_key" ON "Registration"("stripeCheckoutSessionId");

-- CreateIndex
CREATE INDEX "Registration_eventId_status_idx" ON "Registration"("eventId", "status");

-- CreateIndex
CREATE INDEX "Registration_ticketTypeId_status_inventoryExpiresAt_idx" ON "Registration"("ticketTypeId", "status", "inventoryExpiresAt");
