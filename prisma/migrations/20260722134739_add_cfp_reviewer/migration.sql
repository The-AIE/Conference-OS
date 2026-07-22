-- CreateTable
CREATE TABLE "CfpReviewer" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "clerkUserId" TEXT,
    "name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "invitedByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CfpReviewer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CfpReviewer_eventId_email_key" ON "CfpReviewer"("eventId", "email");

-- CreateIndex
CREATE INDEX "CfpReviewer_eventId_idx" ON "CfpReviewer"("eventId");

-- CreateIndex
CREATE INDEX "CfpReviewer_clerkUserId_idx" ON "CfpReviewer"("clerkUserId");

-- AddForeignKey
ALTER TABLE "CfpReviewer" ADD CONSTRAINT "CfpReviewer_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
