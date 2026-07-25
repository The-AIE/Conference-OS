-- CreateEnum
CREATE TYPE "AttendanceEvidenceKind" AS ENUM ('ENTRY_SCAN', 'EXIT_SCAN', 'VIRTUAL_JOIN', 'VIRTUAL_LEAVE', 'CHECKPOINT', 'MANUAL');

-- CreateTable
CREATE TABLE "SessionAttendanceEvidence" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "kind" "AttendanceEvidenceKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "deviceId" TEXT,
    "recordedByClerkId" TEXT,
    "clientEventId" TEXT,
    "virtualRegistrationId" TEXT,
    "confidence" TEXT NOT NULL DEFAULT 'HIGH',
    "supersededId" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionAttendanceEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceException" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sessionId" TEXT,
    "registrationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "detail" JSONB,
    "resolutionNote" TEXT,
    "resolvedByClerkId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceException_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SessionAttendanceEvidence_sessionId_registrationId_occurred_idx" ON "SessionAttendanceEvidence"("sessionId", "registrationId", "occurredAt");

-- CreateIndex
CREATE INDEX "SessionAttendanceEvidence_eventId_registrationId_idx" ON "SessionAttendanceEvidence"("eventId", "registrationId");

-- CreateIndex
CREATE INDEX "SessionAttendanceEvidence_registrationId_kind_idx" ON "SessionAttendanceEvidence"("registrationId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "SessionAttendanceEvidence_eventId_clientEventId_key" ON "SessionAttendanceEvidence"("eventId", "clientEventId");

-- CreateIndex
CREATE INDEX "AttendanceException_eventId_status_createdAt_idx" ON "AttendanceException"("eventId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "AttendanceException_registrationId_idx" ON "AttendanceException"("registrationId");

-- AddForeignKey
ALTER TABLE "SessionAttendanceEvidence" ADD CONSTRAINT "SessionAttendanceEvidence_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionAttendanceEvidence" ADD CONSTRAINT "SessionAttendanceEvidence_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionAttendanceEvidence" ADD CONSTRAINT "SessionAttendanceEvidence_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceException" ADD CONSTRAINT "AttendanceException_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
