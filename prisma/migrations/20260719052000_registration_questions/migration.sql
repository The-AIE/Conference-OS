-- Additive CI/future-environment migration for issue #1.
-- Production remains on the guarded db-push path documented in DEPLOYMENT.md;
-- do not run prisma migrate deploy there until issue #89 is resolved.

CREATE TYPE "RegistrationQuestionType" AS ENUM ('TEXT', 'TEXTAREA', 'SELECT', 'MULTISELECT', 'CHECKBOX', 'DATE', 'NUMBER', 'URL');

CREATE TABLE "RegistrationQuestion" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "helpText" TEXT,
  "type" "RegistrationQuestionType" NOT NULL,
  "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "required" BOOLEAN NOT NULL DEFAULT false,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "displayOrder" INTEGER NOT NULL DEFAULT 0,
  "ticketTypeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "conditionalQuestionId" TEXT,
  "conditionalEquals" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RegistrationQuestion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RegistrationAnswer" (
  "id" TEXT NOT NULL,
  "registrationId" TEXT NOT NULL,
  "questionId" TEXT NOT NULL,
  "value" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RegistrationAnswer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RegistrationQuestion_eventId_active_displayOrder_idx" ON "RegistrationQuestion"("eventId", "active", "displayOrder");
CREATE INDEX "RegistrationQuestion_conditionalQuestionId_idx" ON "RegistrationQuestion"("conditionalQuestionId");
CREATE INDEX "RegistrationAnswer_questionId_idx" ON "RegistrationAnswer"("questionId");
CREATE UNIQUE INDEX "RegistrationAnswer_registrationId_questionId_key" ON "RegistrationAnswer"("registrationId", "questionId");

ALTER TABLE "RegistrationQuestion" ADD CONSTRAINT "RegistrationQuestion_eventId_fkey"
  FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RegistrationQuestion" ADD CONSTRAINT "RegistrationQuestion_conditionalQuestionId_fkey"
  FOREIGN KEY ("conditionalQuestionId") REFERENCES "RegistrationQuestion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RegistrationAnswer" ADD CONSTRAINT "RegistrationAnswer_registrationId_fkey"
  FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RegistrationAnswer" ADD CONSTRAINT "RegistrationAnswer_questionId_fkey"
  FOREIGN KEY ("questionId") REFERENCES "RegistrationQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
