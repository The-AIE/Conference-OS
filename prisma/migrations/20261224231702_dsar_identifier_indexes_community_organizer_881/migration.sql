CREATE INDEX CONCURRENTLY IF NOT EXISTS "CommunityPartnerOrganizer_email_lower_c_idx" ON "CommunityPartnerOrganizer" (lower("email") COLLATE "C");
