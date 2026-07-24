-- #3: Event.customDomain + #137: EmbedConfig (embeddable schedule widget)
-- Additive only.

-- AlterTable
ALTER TABLE "Event" ADD COLUMN "customDomain" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Event_customDomain_key" ON "Event"("customDomain");

-- CreateEnum
CREATE TYPE "EmbedKind" AS ENUM ('SCHEDULE');

-- CreateTable
CREATE TABLE "EmbedConfig" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "kind" "EmbedKind" NOT NULL DEFAULT 'SCHEDULE',
    "token" TEXT NOT NULL,
    "allowedDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedCidrs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmbedConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmbedConfig_token_key" ON "EmbedConfig"("token");

-- CreateIndex
CREATE INDEX "EmbedConfig_eventId_idx" ON "EmbedConfig"("eventId");

-- AddForeignKey
ALTER TABLE "EmbedConfig" ADD CONSTRAINT "EmbedConfig_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
