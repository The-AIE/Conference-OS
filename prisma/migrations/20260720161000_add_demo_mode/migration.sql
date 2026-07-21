-- AlterTable
-- Nullable to satisfy the additive-only schema guard (scripts/schema-diff-guard.mjs).
-- null/false = demo disabled; true = demo enabled.
-- Default false matches the Prisma schema's @default(false).
ALTER TABLE "Event" ADD COLUMN "demoMode" BOOLEAN DEFAULT false;
