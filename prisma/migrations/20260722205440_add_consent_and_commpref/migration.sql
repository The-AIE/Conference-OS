-- CreateTable
CREATE TABLE "AttendeeConsent" (
    "id" TEXT NOT NULL, "eventId" TEXT, "clerkUserId" TEXT, "attendeeEmail" TEXT NOT NULL,
    "purpose" TEXT NOT NULL, "consentText" TEXT NOT NULL, "consentVersion" TEXT, "granted" BOOLEAN NOT NULL,
    "scope" JSONB, "sourceIp" TEXT, "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttendeeConsent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AttendeeConsent_attendeeEmail_idx" ON "AttendeeConsent"("attendeeEmail");
CREATE INDEX "AttendeeConsent_eventId_idx" ON "AttendeeConsent"("eventId");
CREATE INDEX "AttendeeConsent_purpose_idx" ON "AttendeeConsent"("purpose");

-- CreateTable
CREATE TABLE "CommPreference" (
    "id" TEXT NOT NULL, "clerkUserId" TEXT, "email" TEXT NOT NULL, "phone" TEXT, "channel" TEXT NOT NULL,
    "category" TEXT NOT NULL, "optedIn" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CommPreference_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CommPreference_email_channel_category_key" ON "CommPreference"("email", "channel", "category");
CREATE INDEX "CommPreference_clerkUserId_idx" ON "CommPreference"("clerkUserId");
