-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AttendeeConsent_attendeeEmail_lower_idx" ON "AttendeeConsent" (lower("attendeeEmail"));
