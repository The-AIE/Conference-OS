CREATE INDEX CONCURRENTLY IF NOT EXISTS "CommunityPartnerOrganizer_email_lower_idx" ON "CommunityPartnerOrganizer" (lower("email"));
