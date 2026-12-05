-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "PartnerOnboardingInvite_clerkUserId_idx" ON "PartnerOnboardingInvite"("clerkUserId");
