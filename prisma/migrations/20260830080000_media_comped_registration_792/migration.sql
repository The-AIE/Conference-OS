-- #792: media approval creates a comped Registration.
-- Additive only: nullable unique MediaRegistration.registrationId (FK to
-- Registration, SET NULL on delete — same shape as ScholarshipApplication)
-- and Registration.isMediaCredential (boolean, default false — same shape
-- as Registration.isScholarship). Defaults must match Prisma's declared
-- @default(false) byte-for-byte after introspection (BOOLEAN NOT NULL
-- DEFAULT false).

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN "isMediaCredential" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "MediaRegistration" ADD COLUMN "registrationId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "MediaRegistration_registrationId_key" ON "MediaRegistration"("registrationId");

-- AddForeignKey
ALTER TABLE "MediaRegistration" ADD CONSTRAINT "MediaRegistration_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;
