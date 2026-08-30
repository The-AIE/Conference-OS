-- #793: tokenized media resources page (press kit).
-- Additive only: nullable-with-default unique accessToken + revokedAt on
-- MediaRegistration, Event.pressKitBoilerplate, and MediaResourceFile.
-- Existing MediaRegistration rows get a unique Postgres uuid so the unique
-- index can be created without a DML UPDATE (migration-lint rejects UPDATE).
-- The DB-level default is intentionally permanent -- schema.prisma declares
-- accessToken with @default(dbgenerated("gen_random_uuid()")), not a
-- Prisma-client-side @default(cuid()), so this matches exactly with zero
-- schema drift (a DROP DEFAULT afterward is itself rejected by migration-
-- lint as an unclassified non-additive statement, and would just reopen a
-- different drift in the other direction).

-- AlterTable
ALTER TABLE "MediaRegistration" ADD COLUMN "accessToken" TEXT NOT NULL DEFAULT gen_random_uuid()::text;
ALTER TABLE "MediaRegistration" ADD COLUMN "revokedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "MediaRegistration_accessToken_key" ON "MediaRegistration"("accessToken");

-- AlterTable
ALTER TABLE "Event" ADD COLUMN "pressKitBoilerplate" TEXT;

-- CreateTable
CREATE TABLE "MediaResourceFile" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'other',
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaResourceFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MediaResourceFile_eventId_isPublished_idx" ON "MediaResourceFile"("eventId", "isPublished");

-- AddForeignKey
ALTER TABLE "MediaResourceFile" ADD CONSTRAINT "MediaResourceFile_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
