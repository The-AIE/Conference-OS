/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Subject-data inventory for erasure and export (#409).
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

export type CoverageModel = {
  delegate: string;
  model: string;
  email?: readonly string[];
  /** Scalar-list columns matched with Prisma `has` (exact normalized value). */
  emailList?: readonly string[];
  /** Optional third and fourth entries are a kind column and its required value. */
  id?: ReadonlyArray<readonly [string, AnchorName, string?, string?]>;
  redact: Readonly<Record<string, RedactOp>>;
  /** Full id-ordered scan. Used when the personal data is inside JSON. */
  scan?: boolean;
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
  Sponsor: ['id', 'companyName', 'website', 'description', 'contactName', 'contactEmail', 'contactPhone', 'linkedinUrl', 'xHandle', 'createdAt'],
  PromoterReport: ['id', 'promoterName', 'promoterEmail', 'reportData', 'reportType', 'periodStart', 'periodEnd', 'generatedAt', 'sentAt'],
  SupportChat: ['id', 'visitorEmail', 'visitorName', 'escalated', 'escalatedAt', 'flagged', 'flagReason', 'resolvedAt', 'topic', 'sentiment', 'createdAt', 'updatedAt'],
  SupportMessage: ['id', 'role', 'content', 'createdAt'],
  NewsletterSubscriber: ['id', 'email', 'source', 'createdAt'],
  BroadcastRecipient: ['id', 'name', 'email', 'phone', 'channel', 'status', 'error', 'createdAt'],
  Broadcast: ['id', 'channel', 'subject', 'body', 'smsBody', 'audience', 'audienceLabel', 'recipientCount', 'emailSent', 'smsSent', 'failedCount', 'status', 'sentAt', 'createdAt'],
  VolunteerSignup: ['id', 'name', 'email', 'phone', 'notes', 'status', 'createdAt', 'updatedAt'],
  SessionSignup: ['id', 'name', 'email', 'status', 'createdAt', 'updatedAt'],
  SponsorCompTicket: ['id', 'claimedByEmail', 'status', 'createdAt', 'updatedAt'],
  CfpReviewer: ['id', 'email', 'name', 'status', 'inviteSentAt', 'createdAt', 'updatedAt'],
  Vendor: ['id', 'name', 'contactName', 'contactEmail', 'contactPhone', 'website', 'quoteAmountCents', 'quoteReference', 'quoteUrl', 'notes', 'createdAt', 'updatedAt'],
  EulaAcceptance: ['id', 'version', 'acceptedByEmail', 'ipAddress', 'acceptedAt', 'createdAt'],
  BugReport: ['id', 'title', 'description', 'pageContext', 'reporterName', 'reporterEmail', 'status', 'type', 'severity', 'createdAt', 'updatedAt'],
  AttendeeConsent: ['id', 'attendeeEmail', 'purpose', 'consentText', 'consentVersion', 'granted', 'scope', 'sourceIp', 'grantedAt', 'withdrawnAt', 'createdAt', 'updatedAt'],
  CommPreference: ['id', 'email', 'phone', 'channel', 'category', 'optedIn', 'createdAt', 'updatedAt'],
  Invitee: ['id', 'email', 'name', 'status', 'invitedAt', 'openedAt', 'registeredAt', 'suppressed', 'createdAt', 'updatedAt'],
  CrmContact: ['id', 'email', 'firstName', 'lastName', 'phone', 'companyName', 'jobTitle', 'source', 'isProspect', 'tags', 'roleHints', 'createdAt', 'updatedAt'],
  CrmContactEnrichment: ['id', 'companyName', 'jobTitle', 'linkedInUrl', 'companySize', 'industry', 'provider', 'fetchedAt', 'confidence', 'createdAt', 'updatedAt'],
  CrmContactLink: ['id', 'subjectKind', 'createdAt'],
  CrmContactCollision: ['id', 'source', 'sourceLabel', 'incomingEmail', 'incomingFirstName', 'incomingLastName', 'incomingPhone', 'incomingCompanyName', 'incomingJobTitle', 'incomingTags', 'incomingRoleHints', 'incomingSubjectKind', 'existingFirstName', 'existingLastName', 'status', 'resolvedAt', 'createdAt'],
  CrmNote: ['id', 'body', 'createdAt', 'updatedAt'],
  CrmTask: ['id', 'title', 'dueAt', 'completedAt', 'createdAt', 'updatedAt'],
  CrmActivity: ['id', 'kind', 'summary', 'payload', 'createdAt'],
  PushSubscription: ['id', 'email', 'userAgent', 'createdAt', 'updatedAt'],
  EventMember: ['id', 'email', 'role', 'status', 'createdAt', 'updatedAt'],
  CeProgramRole: ['id', 'role', 'email', 'name', 'createdAt', 'updatedAt'],
  SupportCase: ['id', 'number', 'status', 'priority', 'subject', 'fromEmail', 'fromName', 'tags', 'firstResponseAt', 'resolvedAt', 'snoozedUntil', 'csatScore', 'csatComment', 'csatRespondedAt', 'createdAt', 'updatedAt'],
  SupportCaseMessage: ['id', 'direction', 'fromEmail', 'toEmails', 'subject', 'bodyText', 'bodyHtmlSanitized', 'createdAt'],
  SupportCaseParticipant: ['id', 'email', 'name', 'source', 'createdAt'],
  SupportCaseNote: ['id', 'bodyMarkdown', 'createdAt'],
  UnroutedInboundEmail: ['id', 'fromEmail', 'toEmail', 'subject', 'reason', 'createdAt', 'resolvedAt'],
  MediaRegistration: ['id', 'firstName', 'lastName', 'email', 'outlet', 'roleTitle', 'portfolioUrl', 'coverageIntent', 'datesAttending', 'status', 'reviewNotes', 'revokedAt', 'createdAt', 'updatedAt'],
  MediaPartnerApplication: ['id', 'orgName', 'website', 'description', 'contactName', 'contactEmail', 'ctaTitle', 'ctaDescription', 'ctaUrl', 'ctaLabel', 'status', 'reviewNotes', 'createdAt', 'updatedAt'],
  Lead: ['id', 'source', 'firstName', 'lastName', 'email', 'companyName', 'jobTitle', 'capturedAt'],
  OrgPartnerContact: ['id', 'name', 'email', 'role', 'isPrimary', 'createdAt', 'updatedAt'],
  PartnerOnboardingInvite: ['id', 'email', 'status', 'wizardStep', 'expiresAt', 'redeemedAt', 'revokedAt', 'completedAt', 'createdAt', 'updatedAt'],
  QueueRoutingRule: ['id', 'matchKind', 'matchValue', 'priority', 'enabled', 'createdAt', 'updatedAt'],
  CfpSubmissionNote: ['id', 'authorName', 'stage', 'body', 'createdAt'],
  DirectoryProfile: ['id', 'visible', 'fieldVisibility', 'contactPolicy', 'bio', 'interests', 'photoUrl', 'xHandle', 'linkedinUrl', 'websiteUrl', 'githubUrl', 'createdAt', 'updatedAt'],
  DirectoryConnectToken: ['id', 'active', 'createdAt', 'revokedAt'],
  AttendeeMessage: ['id', 'body', 'status', 'deliveredAt', 'failureReason', 'createdAt', 'updatedAt'],
  UserProfile: ['id', 'city', 'state', 'workplace', 'jobTitle', 'bio', 'xHandle', 'linkedinUrl', 'githubUrl', 'youtubeUrl', 'websiteUrl', 'avatarUrl', 'createdAt', 'updatedAt'],
  CeParticipantProfile: ['id', 'profession', 'jurisdiction', 'requestedBodies', 'licenseIdsJson', 'createdAt', 'updatedAt'],
  TermsAcceptance: ['id', 'docType', 'contentSnapshot', 'documentUpdatedAt', 'ip', 'userAgent', 'acceptedAt'],
  SessionReview: ['id', 'rating', 'comment', 'attendeeName', 'status', 'isHighlighted', 'source', 'createdAt'],
  EventReview: ['id', 'rating', 'npsScore', 'comment', 'attendeeName', 'status', 'isHighlighted', 'source', 'createdAt'],
  DomainEvent: ['id', 'name', 'actorType', 'payload', 'dispatchedAt', 'createdAt'],
  AuditLog: ['id', 'actorType', 'action', 'entityType', 'diff', 'createdAt'],
};

/** Rows that are not a single subject's own record. Scan models are shared too. */
export const SHARED_EXPORT_MODELS: ReadonlySet<string> = new Set([
  'AttendeeMessage',
  'BugReport',
  'CfpSubmissionNote',
  'CrmActivity',
  'CrmContactCollision',
  'CrmNote',
  'CrmTask',
  'PromoterReport',
  'SupportCase',
  'SupportCaseMessage',
  'SupportCaseNote',
  'SupportCaseParticipant',
  'SupportMessage',
  'UnroutedInboundEmail',
]);

export const EXPORT_JUSTIFICATION: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  CfpSubmissionNote: {
    authorName:
      'authorName is the display name of the person who wrote the note. The letters auth inside the column name are the word author, not an authentication secret, token, or session.',
  },
};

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
  'Clerk accounts and copies held by Stripe, Beehiiv, Resend, or any other processor outside this database are not erased.',
  'EventTestimonial stores a public author name and quote but no email, Clerk id, or registration id. Matching on the name alone would redact a different person, so the model is exempt.',
  'A name is not an identifier. Discovery and erasure do not select a row from a name, and erasure does not replace a name inside free text or JSON. A shared-record export keeps a leaf string only when it is an exact subject identifier or an allowlisted context key (type, action, timestamps, and ids that are the subject). Every other leaf string in that payload is replaced with a placeholder. Names are not recognised. A name column on a row already tied to the subject by email, phone, Clerk id, or record id is still cleared on erasure. Name-only mentions are tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
  'SupportCaseParticipant is matched by the participant email only. Another person on the same support case is not exported or erased unless that person\'s own email, phone, Clerk id, or record id matches. Shared-case participants are tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
  'SupportCaseMessage is matched by fromEmail only, and SupportCaseNote by authorClerkId only. A message or note that someone else wrote on the subject\'s case is not exported or erased, including when the subject is only a recipient or the row\'s caseId matches. Coverage does not select a row by caseId, threadId, conversationId, groupOrderId, or broadcastId alone. Shared-case content written by others is tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
  'DomainEvent and AuditLog are scanned in id order until a short page. A failed or repeating read aborts the erasure. The scan is not capped into a silent success, and it is unbounded in cost.',
  'Scalar-list email columns are matched with Prisma has against the normalized lookup values. A list entry that differs only by case and is the row\'s only identifier is not selected.',
  'Rows that store only a Clerk id and no email, name, phone, or free-text column (Referral, KarmaLedgerEntry) are not rewritten.',
  'Volunteer waiver acceptance still refuses erasure until manual review. That evidence is not anonymized by this path.',
  'Ledger rows completed before the keyed hash still hold plaintext until the next export or erasure for that same address rewrites them.',
  'DirectoryConnectToken is an opaque capability. Erasure deactivates it and replaces the token. The schema name detector does not see it; the coverage list and its behavior test do.',
  'AttendeeMessage is one shared row matched by either registration id. Erasure does not clear or rewrite the body, so the other participant keeps the text. The registration ids are required foreign keys and are not rewritten; the Registration row they point at is anonymized in place. Export includes the body only when the subject sent the message. A message the subject only received is exported as time and direction, without the body.',
  'UnroutedInboundEmail is one shared inbound row matched by fromEmail or toEmail. Erasure aliases only the subject mailbox and does not clear the subject line or rewrite rawPayload, so the other party keeps that content.',
  'GroupSeat.claimToken is a required unique capability. Erasure anonymizes inviteEmail and leaves the token, because one updateMany cannot assign a different token per seat and a per-seat write would grow with the seat count. An already-issued claim link still resolves until the seat is revoked.',
  'JSON scans replace a phone number only when the harvested phone is at least 5 characters. Phone columns are still cleared.',
] as const;

export const PII_EXEMPTIONS: Readonly<Record<string, string>> = {
  EventTestimonial:
    'Public author name and quote with no email, Clerk id, or registration id. A shared display name would redact the wrong person, so this row is exempt until the model has a subject key.',
};
