-- DSAR #489 / #556: one concurrent index per migration; do not wrap in transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SpeakerComm_cfpSubmissionId_idx" ON "SpeakerComm"("cfpSubmissionId");
