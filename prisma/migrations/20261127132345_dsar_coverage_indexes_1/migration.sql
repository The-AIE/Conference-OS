-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AttendeeConsent_clerkUserId_idx" ON "AttendeeConsent"("clerkUserId");
