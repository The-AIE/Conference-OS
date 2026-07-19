-- Additive CI/future-environment migration for issue #61.
-- Production remains on the guarded db-push path documented in DEPLOYMENT.md;
-- do not run prisma migrate deploy there until issue #89 is resolved.

-- CreateEnum
CREATE TYPE "ScheduleStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN "scheduleStatus" "ScheduleStatus",
ADD COLUMN "schedulePublishedAt" TIMESTAMP(3);
