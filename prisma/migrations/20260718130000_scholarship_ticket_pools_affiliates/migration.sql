-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "scholarshipDenialDiscountPercent" INTEGER;

-- AlterTable
ALTER TABLE "ScholarshipApplication" ADD COLUMN     "affiliateOrganizationId" TEXT,
ADD COLUMN     "approvedTicketTypeId" TEXT,
ADD COLUMN     "registrationId" TEXT;

-- CreateTable
CREATE TABLE "AffiliateOrganization" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactName" TEXT,
    "contactEmail" TEXT,
    "quota" INTEGER NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AffiliateOrganization_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AffiliateOrganization_eventId_name_key" ON "AffiliateOrganization"("eventId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ScholarshipApplication_registrationId_key" ON "ScholarshipApplication"("registrationId");

-- AddForeignKey
ALTER TABLE "ScholarshipApplication" ADD CONSTRAINT "ScholarshipApplication_affiliateOrganizationId_fkey" FOREIGN KEY ("affiliateOrganizationId") REFERENCES "AffiliateOrganization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScholarshipApplication" ADD CONSTRAINT "ScholarshipApplication_approvedTicketTypeId_fkey" FOREIGN KEY ("approvedTicketTypeId") REFERENCES "TicketType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScholarshipApplication" ADD CONSTRAINT "ScholarshipApplication_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AffiliateOrganization" ADD CONSTRAINT "AffiliateOrganization_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
