-- CreateTable
CREATE TABLE "Referral" (
    "id" TEXT NOT NULL, "eventId" TEXT, "referrerClerkId" TEXT NOT NULL, "code" TEXT NOT NULL,
    "channel" TEXT, "clicks" INTEGER NOT NULL DEFAULT 0, "conversions" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Referral_code_key" ON "Referral"("code");
CREATE INDEX "Referral_referrerClerkId_idx" ON "Referral"("referrerClerkId");
CREATE INDEX "Referral_eventId_idx" ON "Referral"("eventId");
