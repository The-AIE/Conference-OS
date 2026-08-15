-- #1313 CrmContactCollision: full incoming-payload snapshot for name
-- collisions on the contact spine. Additive only — new table + indexes + FKs.
-- Zero behavior change until app writers start upserting rows.

-- CreateTable
CREATE TABLE "CrmContactCollision" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceLabel" TEXT,
    "sourceFingerprint" TEXT NOT NULL,
    "incomingEmail" TEXT NOT NULL,
    "incomingFirstName" TEXT,
    "incomingLastName" TEXT,
    "incomingPhone" TEXT,
    "incomingCompanyName" TEXT,
    "incomingJobTitle" TEXT,
    "incomingTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "incomingRoleHints" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "incomingSubjectKind" "CrmSubjectKind" NOT NULL,
    "incomingSubjectId" TEXT NOT NULL,
    "incomingEventId" TEXT,
    "existingFirstName" TEXT,
    "existingLastName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmContactCollision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmContactCollision_organizationId_sourceFingerprint_key" ON "CrmContactCollision"("organizationId", "sourceFingerprint");

-- CreateIndex
CREATE INDEX "CrmContactCollision_organizationId_status_idx" ON "CrmContactCollision"("organizationId", "status");

-- CreateIndex
CREATE INDEX "CrmContactCollision_contactId_idx" ON "CrmContactCollision"("contactId");

-- AddForeignKey
ALTER TABLE "CrmContactCollision" ADD CONSTRAINT "CrmContactCollision_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmContactCollision" ADD CONSTRAINT "CrmContactCollision_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "CrmContact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
