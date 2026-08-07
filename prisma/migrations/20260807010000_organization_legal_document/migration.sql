-- #1108: OrganizationLegalDocument — site-wide legal / policy documents.
--
-- Additive only: one new enum and one new table. No changes to existing
-- tables, columns, or constraints. Existing installs keep serving the
-- in-repo template fallback until an organizer publishes a document.
--
-- Guarded and re-runnable per house style: safe to replay against a database
-- that already has the type/table (e.g. a preview branch created mid-flight).

-- CreateEnum
DO $$
BEGIN
    CREATE TYPE "LegalDocType" AS ENUM (
        'TERMS',
        'PRIVACY',
        'COOKIE',
        'CODE_OF_CONDUCT',
        'ACCESSIBILITY',
        'REFUNDS'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "OrganizationLegalDocument" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "docType" "LegalDocType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "effectiveDate" TIMESTAMP(3),
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrganizationLegalDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationLegalDocument_organizationId_docType_key"
    ON "OrganizationLegalDocument"("organizationId", "docType");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OrganizationLegalDocument_organizationId_isPublished_idx"
    ON "OrganizationLegalDocument"("organizationId", "isPublished");

-- AddForeignKey
DO $$
BEGIN
    ALTER TABLE "OrganizationLegalDocument"
        ADD CONSTRAINT "OrganizationLegalDocument_organizationId_fkey"
        FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
