-- CreateTable
CREATE TABLE "EventPageConfig" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sections" JSONB,
    "heroHeadline" TEXT,
    "heroSubhead" TEXT,
    "heroCtaLabel" TEXT,
    "heroCtaHref" TEXT,
    "aboutBody" TEXT,
    "logoUrl" TEXT,
    "heroImageUrl" TEXT,
    "accentColor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPageConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventPageConfig_eventId_key" ON "EventPageConfig"("eventId");

-- AddForeignKey
ALTER TABLE "EventPageConfig" ADD CONSTRAINT "EventPageConfig_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
