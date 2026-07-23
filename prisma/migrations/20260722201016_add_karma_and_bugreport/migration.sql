-- CreateTable
CREATE TABLE "KarmaActivity" (
    "id" TEXT NOT NULL, "key" TEXT NOT NULL, "label" TEXT NOT NULL, "points" INTEGER NOT NULL,
    "description" TEXT, "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KarmaActivity_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "KarmaActivity_key_key" ON "KarmaActivity"("key");

-- CreateTable
CREATE TABLE "KarmaLedgerEntry" (
    "id" TEXT NOT NULL, "clerkUserId" TEXT NOT NULL, "activityKey" TEXT NOT NULL, "points" INTEGER NOT NULL,
    "eventId" TEXT, "metadata" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KarmaLedgerEntry_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "KarmaLedgerEntry_clerkUserId_idx" ON "KarmaLedgerEntry"("clerkUserId");
CREATE INDEX "KarmaLedgerEntry_activityKey_idx" ON "KarmaLedgerEntry"("activityKey");

-- CreateTable
CREATE TABLE "Badge" (
    "id" TEXT NOT NULL, "key" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT, "iconUrl" TEXT,
    "criteria" JSONB, "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Badge_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Badge_key_key" ON "Badge"("key");

-- CreateTable
CREATE TABLE "UserBadge" (
    "id" TEXT NOT NULL, "clerkUserId" TEXT NOT NULL, "badgeId" TEXT NOT NULL,
    "awardedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserBadge_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UserBadge_clerkUserId_badgeId_key" ON "UserBadge"("clerkUserId", "badgeId");
CREATE INDEX "UserBadge_clerkUserId_idx" ON "UserBadge"("clerkUserId");
ALTER TABLE "UserBadge" ADD CONSTRAINT "UserBadge_badgeId_fkey" FOREIGN KEY ("badgeId") REFERENCES "Badge"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "BugReport" (
    "id" TEXT NOT NULL, "eventId" TEXT, "title" TEXT NOT NULL, "description" TEXT NOT NULL, "pageUrl" TEXT,
    "pageContext" JSONB, "screenshotUrl" TEXT, "reporterName" TEXT, "reporterEmail" TEXT, "reporterClerkId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN', "githubIssueUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BugReport_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BugReport_status_idx" ON "BugReport"("status");
CREATE INDEX "BugReport_eventId_idx" ON "BugReport"("eventId");
