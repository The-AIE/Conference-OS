-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BugReport_reporterEmail_lower_c_idx" ON "BugReport" (lower("reporterEmail") COLLATE "C");
