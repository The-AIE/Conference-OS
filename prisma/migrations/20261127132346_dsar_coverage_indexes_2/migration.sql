-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "EventReview_registrationId_idx" ON "EventReview"("registrationId");
