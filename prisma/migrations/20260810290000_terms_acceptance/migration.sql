-- #20: TermsAcceptance — clickwrap acceptance evidence with content snapshot.
--
-- Additive only: one new table, one FK to Registration, one index.
-- No changes to existing tables, columns, or constraints beyond the FK.
--
-- Guarded and re-runnable per house style: safe to replay against a database
-- that already has the table/constraint/index (e.g. a preview branch mid-flight).

-- CreateTable
CREATE TABLE IF NOT EXISTS "TermsAcceptance" (
    "id" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "docType" "LegalDocType" NOT NULL,
    "contentSnapshot" TEXT NOT NULL,
    "documentUpdatedAt" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "stripeSessionId" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TermsAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TermsAcceptance_registrationId_idx"
    ON "TermsAcceptance"("registrationId");

-- AddForeignKey
DO $$
BEGIN
    ALTER TABLE "TermsAcceptance"
        ADD CONSTRAINT "TermsAcceptance_registrationId_fkey"
        FOREIGN KEY ("registrationId") REFERENCES "Registration"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
