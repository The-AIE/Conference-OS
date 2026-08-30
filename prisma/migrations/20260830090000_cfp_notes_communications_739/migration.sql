-- #739: append-only CFP organizer notes and event-scoped communication copy.
-- Additive only: two new tables, indexes, uniqueness, and cascading FKs.

CREATE TABLE "CfpSubmissionNote" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "authorClerkId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "stage" "CfpStatus" NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CfpSubmissionNote_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CfpCommunicationSettings" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "receivedSubject" TEXT NOT NULL,
    "receivedBody" TEXT NOT NULL,
    "acceptedSubject" TEXT NOT NULL,
    "acceptedBody" TEXT NOT NULL,
    "declinedSubject" TEXT NOT NULL,
    "declinedBody" TEXT NOT NULL,
    "reviewWindowText" TEXT NOT NULL,
    "decisionDateText" TEXT NOT NULL,
    "acceptedNextStepsText" TEXT NOT NULL,
    "updatedByClerkId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CfpCommunicationSettings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CfpSubmissionNote_submissionId_createdAt_idx"
    ON "CfpSubmissionNote"("submissionId", "createdAt");

CREATE UNIQUE INDEX "CfpCommunicationSettings_eventId_key"
    ON "CfpCommunicationSettings"("eventId");

ALTER TABLE "CfpSubmissionNote"
    ADD CONSTRAINT "CfpSubmissionNote_submissionId_fkey"
    FOREIGN KEY ("submissionId") REFERENCES "CfpSubmission"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CfpCommunicationSettings"
    ADD CONSTRAINT "CfpCommunicationSettings_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "Event"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
