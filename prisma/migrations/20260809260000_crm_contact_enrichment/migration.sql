-- #1250 CRM contact enrichment: 1:1 CrmContactEnrichment beside CrmContact.
-- Additive only: new table + unique contactId + index. Entered CrmContact
-- columns are untouched. No renames/drops.

-- CreateTable
CREATE TABLE "CrmContactEnrichment" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "companyName" TEXT,
    "jobTitle" TEXT,
    "linkedInUrl" TEXT,
    "companySize" TEXT,
    "industry" TEXT,
    "provider" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confidence" DOUBLE PRECISION,
    "raw" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmContactEnrichment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmContactEnrichment_contactId_key" ON "CrmContactEnrichment"("contactId");

-- CreateIndex
CREATE INDEX "CrmContactEnrichment_fetchedAt_idx" ON "CrmContactEnrichment"("fetchedAt");

-- AddForeignKey
ALTER TABLE "CrmContactEnrichment" ADD CONSTRAINT "CrmContactEnrichment_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "CrmContact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
