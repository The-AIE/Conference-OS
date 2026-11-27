-- CreateIndex
CREATE INDEX "BugReport_reporterClerkId_idx" ON "BugReport"("reporterClerkId");

-- CreateIndex
CREATE INDEX "CeProgramRole_clerkUserId_idx" ON "CeProgramRole"("clerkUserId");

-- CreateIndex
CREATE INDEX "PartnerOnboardingInvite_clerkUserId_idx" ON "PartnerOnboardingInvite"("clerkUserId");

-- CreateIndex
CREATE INDEX "Sponsor_clerkUserId_idx" ON "Sponsor"("clerkUserId");

-- CreateIndex
CREATE INDEX "VolunteerSignup_clerkUserId_idx" ON "VolunteerSignup"("clerkUserId");


-- SQL-only expression indexes: bytewise alias ranges and normalized phone discovery.
CREATE INDEX "BroadcastRecipient_phone_digits_idx" ON "BroadcastRecipient" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "CommPreference_phone_digits_idx" ON "CommPreference" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "VolunteerSignup_phone_digits_idx" ON "VolunteerSignup" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "Sponsor_contactPhone_digits_idx" ON "Sponsor" (regexp_replace("contactPhone", '[^0-9]', '', 'g'));
CREATE INDEX "Vendor_contactPhone_digits_idx" ON "Vendor" (regexp_replace("contactPhone", '[^0-9]', '', 'g'));
CREATE INDEX "CrmContact_phone_digits_idx" ON "CrmContact" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "VolunteerProfile_phone_digits_idx" ON "VolunteerProfile" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "Registration_phone_digits_idx" ON "Registration" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "ScholarshipApplication_phone_digits_idx" ON "ScholarshipApplication" (regexp_replace("phone", '[^0-9]', '', 'g'));
CREATE INDEX "SpeakerApplicant_emailNorm_lower_c_idx" ON "SpeakerApplicant" (lower("emailNorm") COLLATE "C");
CREATE INDEX "Sponsor_contactEmail_lower_c_idx" ON "Sponsor" (lower("contactEmail") COLLATE "C");
CREATE INDEX "BroadcastRecipient_email_lower_c_idx" ON "BroadcastRecipient" (lower("email") COLLATE "C");
CREATE INDEX "VolunteerSignup_email_lower_c_idx" ON "VolunteerSignup" (lower("email") COLLATE "C");
CREATE INDEX "CfpReviewer_email_lower_c_idx" ON "CfpReviewer" (lower("email") COLLATE "C");
CREATE INDEX "Vendor_contactEmail_lower_c_idx" ON "Vendor" (lower("contactEmail") COLLATE "C");
CREATE INDEX "BugReport_reporterEmail_lower_c_idx" ON "BugReport" (lower("reporterEmail") COLLATE "C");
CREATE INDEX "CommPreference_email_lower_c_idx" ON "CommPreference" (lower("email") COLLATE "C");
CREATE INDEX "CrmContact_email_lower_c_idx" ON "CrmContact" (lower("email") COLLATE "C");
CREATE INDEX "PushSubscription_email_lower_c_idx" ON "PushSubscription" (lower("email") COLLATE "C");
CREATE INDEX "EventMember_email_lower_c_idx" ON "EventMember" (lower("email") COLLATE "C");
CREATE INDEX "CeProgramRole_email_lower_c_idx" ON "CeProgramRole" (lower("email") COLLATE "C");
CREATE INDEX "PartnerOnboardingInvite_email_lower_c_idx" ON "PartnerOnboardingInvite" (lower("email") COLLATE "C");
CREATE INDEX "VolunteerProfile_email_lower_c_idx" ON "VolunteerProfile" (lower("email") COLLATE "C");
CREATE INDEX "VolunteerProfile_emailNormalized_lower_c_idx" ON "VolunteerProfile" (lower("emailNormalized") COLLATE "C");
