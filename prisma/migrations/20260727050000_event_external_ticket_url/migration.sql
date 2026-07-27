-- #784: optional external ticket URL for third-party registration CTAs
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "externalTicketUrl" TEXT;
