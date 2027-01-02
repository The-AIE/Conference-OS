-- Guard the #878 SponsorCompTicket columns for ledgers that already have
-- lastSentAt. 20261224202400_sponsor_pass_assignee_878 stays byte-identical
-- because Conference-OS nonproduction databases already recorded its checksum.
-- ADD COLUMN IF NOT EXISTS is a no-op when those columns are present, and it
-- creates any missing nullable column when they are not. No backfill.

ALTER TABLE "SponsorCompTicket" ADD COLUMN IF NOT EXISTS "assigneeEmail" TEXT;
ALTER TABLE "SponsorCompTicket" ADD COLUMN IF NOT EXISTS "assigneeName" TEXT;
ALTER TABLE "SponsorCompTicket" ADD COLUMN IF NOT EXISTS "lastSentAt" TIMESTAMP(3);
