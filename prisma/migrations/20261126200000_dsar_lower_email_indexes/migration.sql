-- Additive expression indexes for data-subject email discovery (#409 round 11).
-- Discovery matches stored email with lower(column) = ANY($1). A plain btree
-- cannot serve that comparison. actorId is an id and stays on its exact index.
-- IF NOT EXISTS for re-run safety. SQL-only, same pattern as MediaRegistration's
-- lower(email) index: Prisma migrate diff does not represent these expressions.

CREATE INDEX IF NOT EXISTS "AffiliateOrganization_contactEmail_lower_idx" ON "AffiliateOrganization" (lower("contactEmail"));
CREATE INDEX IF NOT EXISTS "AttendeeConsent_attendeeEmail_lower_idx" ON "AttendeeConsent" (lower("attendeeEmail"));
CREATE INDEX IF NOT EXISTS "BroadcastRecipient_email_lower_idx" ON "BroadcastRecipient" (lower("email"));
CREATE INDEX IF NOT EXISTS "BugReport_reporterEmail_lower_idx" ON "BugReport" (lower("reporterEmail"));
CREATE INDEX IF NOT EXISTS "CeProgramRole_email_lower_idx" ON "CeProgramRole" (lower("email"));
CREATE INDEX IF NOT EXISTS "CfpReviewer_email_lower_idx" ON "CfpReviewer" (lower("email"));
CREATE INDEX IF NOT EXISTS "CfpSubmission_email_lower_idx" ON "CfpSubmission" (lower("email"));
CREATE INDEX IF NOT EXISTS "CommPreference_email_lower_idx" ON "CommPreference" (lower("email"));
CREATE INDEX IF NOT EXISTS "CrmContact_email_lower_idx" ON "CrmContact" (lower("email"));
CREATE INDEX IF NOT EXISTS "DataSubjectRequest_subjectEmail_lower_idx" ON "DataSubjectRequest" (lower("subjectEmail"));
CREATE INDEX IF NOT EXISTS "EulaAcceptance_acceptedByEmail_lower_idx" ON "EulaAcceptance" (lower("acceptedByEmail"));
CREATE INDEX IF NOT EXISTS "EventMember_email_lower_idx" ON "EventMember" (lower("email"));
CREATE INDEX IF NOT EXISTS "GroupOrder_purchaserEmail_lower_idx" ON "GroupOrder" (lower("purchaserEmail"));
CREATE INDEX IF NOT EXISTS "GroupSeat_inviteEmail_lower_idx" ON "GroupSeat" (lower("inviteEmail"));
CREATE INDEX IF NOT EXISTS "Invitee_email_lower_idx" ON "Invitee" (lower("email"));
CREATE INDEX IF NOT EXISTS "Lead_email_lower_idx" ON "Lead" (lower("email"));
CREATE INDEX IF NOT EXISTS "MediaPartnerApplication_contactEmail_lower_idx" ON "MediaPartnerApplication" (lower("contactEmail"));
CREATE INDEX IF NOT EXISTS "MediaRegistration_email_lower_idx" ON "MediaRegistration" (lower("email"));
CREATE INDEX IF NOT EXISTS "NewsletterSubscriber_email_lower_idx" ON "NewsletterSubscriber" (lower("email"));
CREATE INDEX IF NOT EXISTS "OrgPartnerContact_email_lower_idx" ON "OrgPartnerContact" (lower("email"));
CREATE INDEX IF NOT EXISTS "PartnerOnboardingInvite_email_lower_idx" ON "PartnerOnboardingInvite" (lower("email"));
CREATE INDEX IF NOT EXISTS "PushSubscription_email_lower_idx" ON "PushSubscription" (lower("email"));
CREATE INDEX IF NOT EXISTS "Registration_email_lower_idx" ON "Registration" (lower("email"));
CREATE INDEX IF NOT EXISTS "ScholarshipApplication_email_lower_idx" ON "ScholarshipApplication" (lower("email"));
CREATE INDEX IF NOT EXISTS "SessionSignup_email_lower_idx" ON "SessionSignup" (lower("email"));
CREATE INDEX IF NOT EXISTS "SpeakerApplicant_emailNorm_lower_idx" ON "SpeakerApplicant" (lower("emailNorm"));
CREATE INDEX IF NOT EXISTS "SpeakerComm_recipientEmail_lower_idx" ON "SpeakerComm" (lower("recipientEmail"));
CREATE INDEX IF NOT EXISTS "Sponsor_contactEmail_lower_idx" ON "Sponsor" (lower("contactEmail"));
CREATE INDEX IF NOT EXISTS "SponsorCompTicket_claimedByEmail_lower_idx" ON "SponsorCompTicket" (lower("claimedByEmail"));
CREATE INDEX IF NOT EXISTS "SupportCase_fromEmail_lower_idx" ON "SupportCase" (lower("fromEmail"));
CREATE INDEX IF NOT EXISTS "SupportCaseParticipant_email_lower_idx" ON "SupportCaseParticipant" (lower("email"));
CREATE INDEX IF NOT EXISTS "SupportChat_visitorEmail_lower_idx" ON "SupportChat" (lower("visitorEmail"));
CREATE INDEX IF NOT EXISTS "TicketOrder_purchaserEmail_lower_idx" ON "TicketOrder" (lower("purchaserEmail"));
CREATE INDEX IF NOT EXISTS "TicketOrder_billingEmail_lower_idx" ON "TicketOrder" (lower("billingEmail"));
CREATE INDEX IF NOT EXISTS "Vendor_contactEmail_lower_idx" ON "Vendor" (lower("contactEmail"));
CREATE INDEX IF NOT EXISTS "VirtualRegistration_email_lower_idx" ON "VirtualRegistration" (lower("email"));
CREATE INDEX IF NOT EXISTS "VolunteerProfile_email_lower_idx" ON "VolunteerProfile" (lower("email"));
CREATE INDEX IF NOT EXISTS "VolunteerProfile_emailNormalized_lower_idx" ON "VolunteerProfile" (lower("emailNormalized"));
CREATE INDEX IF NOT EXISTS "VolunteerSignup_email_lower_idx" ON "VolunteerSignup" (lower("email"));
