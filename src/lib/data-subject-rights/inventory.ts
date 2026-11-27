/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Subject-data inventory for erasure and export (#409).
 *
 * Catalog contract for the staged data-subject rights implementation.
 * Discovery is read-only in layer 2; catalog write/export policies are wired
 * in layers 3 and 4. KNOWN_LIMITS describes that final contract.
 *
 * `ERASE_DELEGATES` are the models `erase.ts` already rewrites.
 * `COVERAGE_MODELS` are rewritten by the coverage engine. `LEDGER_MODELS`
 * store the request itself as a keyed hash. `PII_EXEMPTIONS` are models
 * the schema marks as personal but that erasure must not guess at.
 * A model in none of these fails the schema test.
 */

export type RedactOp =
  | 'alias'
  /** Replace any stored mailbox on a row already tied to the subject. */
  | 'aliasAny'
  /** Per-row alias for independently selected alternate mailboxes under unique keys. */
  | 'aliasRow'
  | 'name'
  | 'text'
  | 'null'
  | 'json'
  | 'empty'
  | 'emails'
  | 'token'
  | 'off';

export type AnchorName =
  | 'registration'
  | 'clerk'
  | 'contact'
  | 'cfp'
  | 'volunteer'
  | 'chat'
  | 'case'
  | 'subject';

export type CoverageOwnership = 'owned' | 'config';

export type CoverageModel = {
  delegate: string;
  model: string;
  /**
   * `owned` is the subject's own record. `config` is operational configuration
   * (Event, Organization, site/install settings) and is never erased or exported.
   */
  ownership: CoverageOwnership;
  /**
   * Required when a selector is a foreign key to another model.
   * Names why that key is the subject's own record.
   */
  ownershipJustification?: string;
  email?: readonly string[];
  phone?: readonly string[];
  /** Scalar-list columns matched with Prisma `has` (exact normalized value). */
  emailList?: readonly string[];
  /** Optional third and fourth entries are a kind column and its required value. */
  id?: ReadonlyArray<readonly [string, AnchorName, string?, string?]>;
  redact: Readonly<Record<string, RedactOp>>;
  /** Indexed `actorId` lookup (clerk id, mailbox, or harvested record id). */
  actor?: boolean;
  /**
   * Columns copied into a DSAR export. An empty list is not an allowlist.
   * Secrets, capability material, and internal foreign keys stay off it.
   */
  exportFields: readonly string[];
  /** One row can name several people. Export walks values down to this subject. */
  shared?: boolean;
  /** Allowlisted names that match the secret-name pattern, with a real reason. */
  exportJustification?: Readonly<Record<string, string>>;
};

/**
 * Explicit export columns, keyed by schema model. This is not derived by
 * stripping secret-looking names off the table.
 */
export const EXPORT_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  Event: ['id', 'name', 'slug', 'description', 'supportEmail', 'status', 'startDate', 'endDate', 'timezone'],
  Organization: ['id', 'name', 'tagline', 'location', 'legalEntityName', 'contactEmail', 'createdAt', 'updatedAt'],
  GroupOrder: ['id', 'purchaserFirstName', 'purchaserLastName', 'purchaserEmail', 'quantity', 'unitPriceCents', 'amountCents', 'currency', 'paymentMethod', 'paymentStatus', 'status', 'claimExpiresAt', 'paidAt', 'createdAt', 'updatedAt'],
  AffiliateOrganization: ['id', 'name', 'contactName', 'contactEmail', 'quota', 'notes', 'createdAt'],
  SpeakerApplicant: ['id', 'emailNorm', 'firstName', 'lastName', 'organization', 'jobTitle', 'linkedinUrl', 'outreachOptIn', 'disposition', 'notes', 'firstSeenAt', 'lastSeenAt'],
  SupportChat: ['id', 'visitorEmail', 'visitorName', 'escalated', 'escalatedAt', 'flagged', 'flagReason', 'resolvedAt', 'topic', 'sentiment', 'createdAt', 'updatedAt'],
  NewsletterSubscriber: ['id', 'email', 'source', 'createdAt'], BroadcastRecipient: ['id', 'name', 'email', 'phone', 'channel', 'status', 'error', 'createdAt'],
  VolunteerSignup: ['id', 'name', 'email', 'phone', 'notes', 'status', 'createdAt', 'updatedAt'], SessionSignup: ['id', 'name', 'email', 'status', 'createdAt', 'updatedAt'],
  SponsorCompTicket: ['id', 'claimedByEmail', 'status', 'createdAt', 'updatedAt'], CfpReviewer: ['id', 'email', 'name', 'status', 'inviteSentAt', 'createdAt', 'updatedAt'],
  Vendor: ['id', 'name', 'contactName', 'contactEmail', 'contactPhone', 'website', 'quoteAmountCents', 'quoteReference', 'quoteUrl', 'notes', 'createdAt', 'updatedAt'],
  EulaAcceptance: ['id', 'version', 'acceptedByEmail', 'ipAddress', 'acceptedAt', 'createdAt'],
  BugReport: ['id', 'title', 'description', 'pageContext', 'reporterName', 'reporterEmail', 'status', 'type', 'severity', 'createdAt', 'updatedAt'],
  AttendeeConsent: ['id', 'attendeeEmail', 'purpose', 'consentText', 'consentVersion', 'granted', 'scope', 'sourceIp', 'grantedAt', 'withdrawnAt', 'createdAt', 'updatedAt'],
  CommPreference: ['id', 'email', 'phone', 'channel', 'category', 'optedIn', 'createdAt', 'updatedAt'],
  Invitee: ['id', 'email', 'name', 'status', 'invitedAt', 'openedAt', 'registeredAt', 'suppressed', 'createdAt', 'updatedAt'],
  CrmContact: ['id', 'email', 'firstName', 'lastName', 'phone', 'companyName', 'jobTitle', 'source', 'isProspect', 'tags', 'roleHints', 'createdAt', 'updatedAt'],
  CrmContactEnrichment: ['id', 'companyName', 'jobTitle', 'linkedInUrl', 'companySize', 'industry', 'provider', 'fetchedAt', 'confidence', 'createdAt', 'updatedAt'],
  CrmContactLink: ['id', 'subjectKind', 'createdAt'], PushSubscription: ['id', 'email', 'userAgent', 'createdAt', 'updatedAt'],
  EventMember: ['id', 'email', 'role', 'status', 'createdAt', 'updatedAt'], CeProgramRole: ['id', 'role', 'email', 'name', 'createdAt', 'updatedAt'],
  SupportCase: ['id', 'number', 'status', 'priority', 'subject', 'fromEmail', 'fromName', 'tags', 'firstResponseAt', 'resolvedAt', 'snoozedUntil', 'csatScore', 'csatComment', 'csatRespondedAt', 'createdAt', 'updatedAt'],
  SupportCaseParticipant: ['id', 'email', 'name', 'source', 'createdAt'],
  MediaRegistration: ['id', 'firstName', 'lastName', 'email', 'outlet', 'roleTitle', 'portfolioUrl', 'coverageIntent', 'datesAttending', 'status', 'reviewNotes', 'revokedAt', 'createdAt', 'updatedAt'],
  MediaPartnerApplication: ['id', 'orgName', 'website', 'description', 'contactName', 'contactEmail', 'ctaTitle', 'ctaDescription', 'ctaUrl', 'ctaLabel', 'status', 'reviewNotes', 'createdAt', 'updatedAt'],
  Lead: ['id', 'source', 'firstName', 'lastName', 'email', 'companyName', 'jobTitle', 'capturedAt'], OrgPartnerContact: ['id', 'name', 'email', 'role', 'isPrimary', 'createdAt', 'updatedAt'],
  PartnerOnboardingInvite: ['id', 'email', 'status', 'wizardStep', 'expiresAt', 'redeemedAt', 'revokedAt', 'completedAt', 'createdAt', 'updatedAt'],
  QueueRoutingRule: ['id', 'matchKind', 'matchValue', 'priority', 'enabled', 'createdAt', 'updatedAt'],
  DirectoryProfile: ['id', 'visible', 'fieldVisibility', 'contactPolicy', 'bio', 'interests', 'photoUrl', 'xHandle', 'linkedinUrl', 'websiteUrl', 'githubUrl', 'createdAt', 'updatedAt'],
  DirectoryConnectToken: ['id', 'active', 'createdAt', 'revokedAt'],
  UserProfile: ['id', 'city', 'state', 'workplace', 'jobTitle', 'bio', 'xHandle', 'linkedinUrl', 'githubUrl', 'youtubeUrl', 'websiteUrl', 'avatarUrl', 'createdAt', 'updatedAt'],
  CeParticipantProfile: ['id', 'profession', 'jurisdiction', 'requestedBodies', 'licenseIdsJson', 'createdAt', 'updatedAt'],
  TermsAcceptance: ['id', 'docType', 'contentSnapshot', 'documentUpdatedAt', 'ip', 'userAgent', 'acceptedAt'],
  SessionReview: ['id', 'rating', 'comment', 'attendeeName', 'status', 'isHighlighted', 'source', 'createdAt'],
  EventReview: ['id', 'rating', 'npsScore', 'comment', 'attendeeName', 'status', 'isHighlighted', 'source', 'createdAt'],
  DomainEvent: ['id', 'name', 'actorType', 'payload', 'dispatchedAt', 'createdAt'], AuditLog: ['id', 'actorType', 'action', 'entityType', 'diff', 'createdAt'],
};

/** Rows that are not a single subject's own record. Actor/entity log models are shared too. */
export const SHARED_EXPORT_MODELS: ReadonlySet<string> = new Set([
  'BugReport',
  'SupportCase',
  'SupportCaseParticipant',
  'DomainEvent',
  'AuditLog',
]);

export const EXPORT_JUSTIFICATION: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

export const ERASE_DELEGATES = [
  'registration',
  'registrationAnswer',
  'scholarshipApplication',
  'virtualRegistration',
  'ticketOrder',
  'groupSeat',
  'cfpSubmission',
  'speakerComm',
  'volunteerProfile',
  'volunteerBenefitGrant',
] as const;

export const ERASE_MODELS = [
  'Registration',
  'RegistrationAnswer',
  'ScholarshipApplication',
  'VirtualRegistration',
  'TicketOrder',
  'GroupSeat',
  'CfpSubmission',
  'SpeakerComm',
  'VolunteerProfile',
  'VolunteerBenefitGrant',
] as const;

export const LEDGER_MODELS = ['DataSubjectRequest'] as const;

/**
 * Real limits of this erasure. The schema test requires this list to stay
 * non-empty and each entry to say what is not erased.
 */
export const KNOWN_LIMITS = [
  'Export reads use one RepeatableRead database snapshot with a 60-second timeout, so ownership checks and dependent rows describe the same point in time. Concurrent erasure confirmations for the same email compete for a unique keyed claim. Terminal states release it; a retry retires claims idle for more than 15 minutes as FAILED with an audit receipt before proceeding. Already-existing requests with older plaintext subjects are checked too. Older app versions do not populate the claim: pause erasure and export entry points and drain old invocations before rollout or rollback; mixed-version concurrency is not protected.',
  'Sponsor is a linked/multi-person row — #421. It is a company record: clerkUserId binds the first onboarding invite redeemer, who may differ from the embedded contact. Sponsor is neither erased nor exported.',
  'Clerk accounts and copies held by Stripe, Beehiiv, Resend, or any other processor outside this database are not erased.',
  'EventTestimonial stores a public author name and quote but no email, Clerk id, or registration id. Matching on the name alone would redact a different person, so the model is exempt.',
  'A name is not an identifier. Discovery and erasure do not select a row from a name, and erasure does not replace a name inside free text or JSON. A shared-payload export keeps a leaf only when the exact matcher attributes it to the subject or the key is an allowlisted context key (type, action, entity type, timestamps). Every other leaf — string, number, boolean, or null — is replaced with a placeholder. Names are not recognised. A name column on a row already tied to the subject by the requested email, a request-supplied phone, or a verified Clerk id is still cleared on erasure. Name-only mentions are tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
  'SupportCaseParticipant is matched by the participant email only. Another person on the same support case is not exported or erased unless that person\'s own email is the requested address.',
  'Linked and multi-person rows are not erased or exported. That includes AttendeeMessage, Broadcast, CfpReviewRecusal, CfpScore, CfpSubmissionNote, CrmActivity, CrmContactCollision, CrmNote, CrmTask, PromoterReport, Referral, SupportCaseMessage, SupportCaseNote, SupportMessage, and UnroutedInboundEmail. Each is a linked/multi-person row — #421. A coverage entry may select through a foreign key only when it is marked owned and the justification names why that key is the subject\'s own record.',
  'Configuration is never subject data. Event, Organization, QueueRoutingRule, and site/install settings are catalogued CONFIG and are excluded from erase and export. Erasing an address that is Event.supportEmail or Organization.contactEmail leaves that operational column unchanged. Event.earlyAccessEmails is the same class of install configuration.',
  'Identifiers are not discovered from data rows. The subject set is fixed at the start: the requested email, the Clerk user id of the account whose verified email equals that address, and a phone only when the request supplies one. The Clerk id comes from the identity provider, not from a clerkUserId column on an email-matched row. Additional emails or phones must be supplied in the request. Discovery is read-only and uses indexed lookups on that fixed set only. Ordinary logs do not scan DomainEvent.payload or AuditLog.diff. Legacy erasure, export, and watchdog process receipts are the exception: a compatibility scan selects by action or event name and checks JSON for the requested email regardless of actor. Person identifiers do not grow from data rows. A phone or Clerk id stored on a matched row is not added to the set. The ids of the subject\'s own Registration, CfpSubmission, VolunteerProfile, and CrmContact rows, matched by that fixed email, request-supplied phone, or verified Clerk id, select owned catalog entries keyed by those ids. Those record ids are not new person identifiers and are never taken from a linked row. A row reached only through an id learned from a linked row is not selected. DomainEvent is selected by an exact indexed actorId match when that actor is the verified Clerk id or the requested email. AuditLog is selected by an exact indexed actorId match on the same terms. actorId is an id, not an email column. An ordinary log whose actor is not the subject is left even when the JSON names the subject; the process-receipt compatibility scan only rewrites matching plaintext emails.',
  'Writes use up to three Serializable passes after indexed discovery, each with a 60-second timeout. Post-commit verification uses one RepeatableRead snapshot for primary rows, dependent answers, coverage, and rediscovered ledger rows. It includes answers on previously erased registrations. New data committed after that snapshot requires another erasure; completion is evidence about the snapshot, not a permanent write barrier. Each write pass and completion checks that the request still owns its PROCESSING claim. A timed-out pass rolls back and the request is FAILED; earlier committed passes remain applied. A re-run is safe and idempotent. Erasure, export, and watchdog process receipts are retained even when their actor is the subject.',
  'Scalar-list email columns are matched with Prisma has against the normalized lookup values. A list entry that differs only by case and is the row\'s only identifier is not selected.',
  'Rows that store only a Clerk id and no email, name, phone, or free-text column (KarmaLedgerEntry) are not rewritten. Referral is a linked/multi-person row — #421 and is exempt.',
  'Volunteer waiver acceptance still refuses erasure until manual review. That evidence is not anonymized by this path.',
  'Plaintext ledger rows, including PROCESSING rows, are rewritten while preserving updatedAt so privacy housekeeping cannot renew the watchdog deadline. Ledger rows completed before the keyed hash still hold plaintext until the next export or erasure for that same address rewrites them. The rewrite compares the trimmed, lowercased address, so a stored `ADA@example.com` matches a request for `ada@example.com`. The erasure rewrite commits in the same Serializable transaction as the subject writes; a failure after discovery leaves those rows unchanged.',
  'DirectoryConnectToken is an opaque capability. Erasure deactivates it and replaces the token when the row is selected. The schema name detector does not see it; the coverage list and its behavior test do.',
  'JSON redaction replaces a phone number only when the request supplies that phone, it is at least 5 characters, and the leaf is the subject\'s identifier. A phone stored on a matched row is not added to the set. Other numbers, booleans, and nulls in a shared payload are left in place on erasure. Normalized phone columns select owned catalog rows, Registration, ScholarshipApplication, and VolunteerProfile when the request supplies at least five trimmed characters; no owned phone column is deliberately excluded. This preserves the legacy character threshold, not a five-digit minimum; short or reused phone numbers can identify multiple rows, so the supplied number must be verified as belonging to the requester. Phone columns on a row selected by email are still cleared.',
  'An AuditLog row is selected by an exact actorId match only. A row whose entityId is the subject Clerk id, or any other subject record id, is not exported and its diff is not rewritten when actorId belongs to another person. A staff audit of the subject (actorId staff_123, entityId the subject Clerk id) stays unchanged. DomainEvent has no entity selector and is selected by an exact actorId match only. Tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
] as const;

function linkedRow(because: string): string {
  return `linked/multi-person row — #421. ${because}`;
}

export const PII_EXEMPTIONS: Readonly<Record<string, string>> = {
  Sponsor: 'Sponsor is a linked/multi-person row — #421. It is a company record: clerkUserId binds the first onboarding invite redeemer, who may differ from the embedded contact. Sponsor is neither erased nor exported.',
  EventTestimonial:
    'Public author name and quote with no email, Clerk id, or registration id. A shared display name would redact the wrong person, so this row is exempt until the model has a subject key.',
  AttendeeMessage: linkedRow(
    'One message row names both the sender and the recipient, so erasure and export leave the row unchanged.',
  ),
  Broadcast: linkedRow(
    'A broadcast body and audience name many recipients, so erasure and export leave the row unchanged.',
  ),
  CfpReviewRecusal: linkedRow(
    'A recusal is a reviewer\'s note on someone else\'s submission, so erasure and export leave the row unchanged.',
  ),
  CfpScore: linkedRow(
    'A score is a reviewer\'s judgment of someone else\'s submission, so erasure and export leave the row unchanged.',
  ),
  CfpSubmissionNote: linkedRow(
    'A note is reached through the submission id and may be written by another person, so erasure and export leave the row unchanged.',
  ),
  CrmActivity: linkedRow(
    'Activity is reached through another record\'s id and can name more than one person, so erasure and export leave the row unchanged.',
  ),
  CrmContactCollision: linkedRow(
    'A collision stores the existing contact and the incoming person together, so erasure and export leave both sides unchanged.',
  ),
  CrmNote: linkedRow(
    'A note is reached through another record\'s id and may be written by someone else, so erasure and export leave the row unchanged.',
  ),
  CrmTask: linkedRow(
    'A task is reached through another record\'s id and may describe someone else, so erasure and export leave the row unchanged.',
  ),
  PromoterReport: linkedRow(
    'A promoter report payload can list many people, so erasure and export leave the row unchanged.',
  ),
  Referral: linkedRow(
    'A referral is the referrer\'s link rather than the referred person\'s own record, so erasure and export leave the row unchanged.',
  ),
  SupportCaseMessage: linkedRow(
    'Case content can quote or address another person, so erasure and export leave the message unchanged.',
  ),
  SupportCaseNote: linkedRow(
    'A case note is content on a shared case and may be written by someone else, so erasure and export leave the row unchanged.',
  ),
  SupportMessage: linkedRow(
    'A chat message is reached through the chat id and can be written by someone other than the visitor, so erasure and export leave the row unchanged.',
  ),
  UnroutedInboundEmail: linkedRow(
    'One inbound row names both the sender and the recipient, so erasure and export leave the row unchanged.',
  ),
};

/** Primary write columns from the round-22 payloads; layer 3 consumes this contract. */
export const PRIMARY_WRITE_FIELDS = {
  Registration: ['firstName', 'lastName', 'email', 'phone', 'emailVerifyTokenHash', 'emailVerifyExpiresAt', 'phoneVerifyCodeHash', 'phoneVerifyExpiresAt', 'transferTokenHash', 'transferTokenExpiresAt'],
  RegistrationAnswer: ['value'],
  ScholarshipApplication: ['firstName', 'lastName', 'email', 'phone', 'organization', 'linkedinUrl', 'xHandle', 'referredBy', 'categoryDetail', 'careerSituation', 'whyAttending'],
  VirtualRegistration: ['firstName', 'lastName', 'email', 'organization'],
  TicketOrder: ['purchaserFirstName', 'purchaserLastName', 'purchaserEmail', 'billingCompany', 'billingContactName', 'billingEmail', 'billingAddress', 'taxId'],
  GroupSeat: ['inviteEmail'],
  CfpSubmission: ['firstName', 'lastName', 'email', 'bio', 'photoUrl', 'organization', 'jobTitle', 'linkedinUrl', 'xHandle', 'youtubeUrl', 'websiteUrl', 'speakerNotes', 'travelDetails', 'avNeeds', 'shirtSize'],
  SpeakerComm: ['recipientName', 'recipientEmail', 'body', 'subject'],
  VolunteerProfile: ['name', 'email', 'emailNormalized', 'phone', 'interests', 'availability', 'skills', 'otherHelp', 'internalNotes', 'status', 'statusUpdatedAt', 'statusUpdatedById'],
  VolunteerBenefitGrant: ['labelSnapshot', 'conditionsSnapshot'],
} as const satisfies Record<(typeof ERASE_MODELS)[number], readonly string[]>;

/** Independently maintained pending-check read set. Every write column must be checked. */
export const PRIMARY_PENDING_FIELDS = {
  Registration: ['firstName', 'lastName', 'email', 'phone', 'emailVerifyTokenHash', 'emailVerifyExpiresAt', 'phoneVerifyCodeHash', 'phoneVerifyExpiresAt', 'transferTokenHash', 'transferTokenExpiresAt'],
  RegistrationAnswer: ['value'],
  ScholarshipApplication: ['firstName', 'lastName', 'email', 'phone', 'organization', 'linkedinUrl', 'xHandle', 'referredBy', 'categoryDetail', 'careerSituation', 'whyAttending'],
  VirtualRegistration: ['firstName', 'lastName', 'email', 'organization'],
  TicketOrder: ['purchaserFirstName', 'purchaserLastName', 'purchaserEmail', 'billingCompany', 'billingContactName', 'billingEmail', 'billingAddress', 'taxId'],
  GroupSeat: ['inviteEmail'],
  CfpSubmission: ['firstName', 'lastName', 'email', 'bio', 'photoUrl', 'organization', 'jobTitle', 'linkedinUrl', 'xHandle', 'youtubeUrl', 'websiteUrl', 'speakerNotes', 'travelDetails', 'avNeeds', 'shirtSize'],
  SpeakerComm: ['recipientName', 'recipientEmail', 'body', 'subject'],
  VolunteerProfile: ['name', 'email', 'emailNormalized', 'phone', 'interests', 'availability', 'skills', 'otherHelp', 'internalNotes', 'status', 'statusUpdatedAt', 'statusUpdatedById'],
  VolunteerBenefitGrant: ['labelSnapshot', 'conditionsSnapshot'],
} as const satisfies Record<(typeof ERASE_MODELS)[number], readonly string[]>;
