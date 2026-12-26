-- #874. Run docs/release-architecture/sponsor-entitlements-preflight.sql first.
-- Only exact parent indexes may be reused. No packages are configured here.
-- CreateEnum
CREATE TYPE "SponsorTicketClass" AS ENUM ('CONFERENCE', 'TRAINING');

-- CreateTable
CREATE TABLE "SponsorEntitlementPolicy" (
    "eventId" TEXT NOT NULL,
    "ticketsConfigured" BOOLEAN NOT NULL DEFAULT false,
    "reportsConfigured" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SponsorEntitlementPolicy_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "SponsorTicketRule" (
    "ticketTypeId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "classification" "SponsorTicketClass",
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "requiredTrainingQuestionId" TEXT,

    CONSTRAINT "SponsorTicketRule_training_check" CHECK (
        "requiredTrainingQuestionId" IS NULL OR "classification" IS NOT DISTINCT FROM 'TRAINING'
    ),
    CONSTRAINT "SponsorTicketRule_pkey" PRIMARY KEY ("ticketTypeId","eventId")
);

-- CreateTable
CREATE TABLE "SponsorEntitlementSource" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "tierId" TEXT,
    "addOnId" TEXT,
    "eventSponsorId" TEXT,
    "attendeeReportAllowed" BOOLEAN,
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalReason" TEXT,

    CONSTRAINT "SponsorEntitlementSource_target_check" CHECK (
        num_nonnulls("tierId", "addOnId", "eventSponsorId") = 1
    ),
    CONSTRAINT "SponsorEntitlementSource_approval_check" CHECK (
        CASE WHEN "eventSponsorId" IS NULL THEN
            "approvedByUserId" IS NULL AND "approvedAt" IS NULL AND "approvalReason" IS NULL
        ELSE
            "approvedByUserId" IS NOT NULL AND "approvedByUserId" ~ '[^[:space:]]'
            AND "approvedAt" IS NOT NULL AND isfinite("approvedAt")
            AND "approvalReason" IS NOT NULL AND "approvalReason" ~ '[^[:space:]]'
        END
    ),
    CONSTRAINT "SponsorEntitlementSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorTicketAllowance" (
    "sourceId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticketTypeId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "SponsorTicketAllowance_quantity_check" CHECK ("quantity" >= 0),
    CONSTRAINT "SponsorTicketAllowance_pkey" PRIMARY KEY ("sourceId","ticketTypeId")
);

-- CreateIndex
CREATE INDEX "SponsorTicketRule_eventId_idx" ON "SponsorTicketRule"("eventId");

-- CreateIndex
CREATE INDEX "SponsorTicketRule_requiredTrainingQuestionId_eventId_idx" ON "SponsorTicketRule"("requiredTrainingQuestionId", "eventId");

-- CreateIndex
CREATE INDEX "SponsorEntitlementSource_eventId_idx" ON "SponsorEntitlementSource"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorEntitlementSource_id_eventId_key" ON "SponsorEntitlementSource"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorEntitlementSource_tierId_eventId_key" ON "SponsorEntitlementSource"("tierId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorEntitlementSource_addOnId_eventId_key" ON "SponsorEntitlementSource"("addOnId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorEntitlementSource_eventSponsorId_eventId_key" ON "SponsorEntitlementSource"("eventSponsorId", "eventId");

-- CreateIndex
CREATE INDEX "SponsorTicketAllowance_ticketTypeId_eventId_idx" ON "SponsorTicketAllowance"("ticketTypeId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EventSponsor_id_eventId_key" ON "EventSponsor"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "RegistrationQuestion_id_eventId_key" ON "RegistrationQuestion"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SponsorAddOn_id_eventId_key" ON "SponsorAddOn"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SponsorTier_id_eventId_key" ON "SponsorTier"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "TicketType_id_eventId_key" ON "TicketType"("id", "eventId");

-- Direct Event cascades remove rules and sources in the same deletion wave
-- as the parents they protect. Deleting only a referenced parent must fail.
-- AddForeignKey
ALTER TABLE "SponsorEntitlementPolicy" ADD CONSTRAINT "SponsorEntitlementPolicy_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorTicketRule" ADD CONSTRAINT "SponsorTicketRule_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorTicketRule" ADD CONSTRAINT "SponsorTicketRule_ticketTypeId_eventId_fkey" FOREIGN KEY ("ticketTypeId", "eventId") REFERENCES "TicketType"("id", "eventId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorTicketRule" ADD CONSTRAINT "SponsorTicketRule_requiredTrainingQuestionId_eventId_fkey" FOREIGN KEY ("requiredTrainingQuestionId", "eventId") REFERENCES "RegistrationQuestion"("id", "eventId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorEntitlementSource" ADD CONSTRAINT "SponsorEntitlementSource_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorEntitlementSource" ADD CONSTRAINT "SponsorEntitlementSource_policy_fkey" FOREIGN KEY ("eventId") REFERENCES "SponsorEntitlementPolicy"("eventId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorEntitlementSource" ADD CONSTRAINT "SponsorEntitlementSource_tierId_eventId_fkey" FOREIGN KEY ("tierId", "eventId") REFERENCES "SponsorTier"("id", "eventId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorEntitlementSource" ADD CONSTRAINT "SponsorEntitlementSource_addOnId_eventId_fkey" FOREIGN KEY ("addOnId", "eventId") REFERENCES "SponsorAddOn"("id", "eventId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorEntitlementSource" ADD CONSTRAINT "SponsorEntitlementSource_eventSponsorId_eventId_fkey" FOREIGN KEY ("eventSponsorId", "eventId") REFERENCES "EventSponsor"("id", "eventId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorTicketAllowance" ADD CONSTRAINT "SponsorTicketAllowance_sourceId_eventId_fkey" FOREIGN KEY ("sourceId", "eventId") REFERENCES "SponsorEntitlementSource"("id", "eventId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SponsorTicketAllowance" ADD CONSTRAINT "SponsorTicketAllowance_ticketTypeId_eventId_fkey" FOREIGN KEY ("ticketTypeId", "eventId") REFERENCES "TicketType"("id", "eventId") ON DELETE CASCADE ON UPDATE RESTRICT;
