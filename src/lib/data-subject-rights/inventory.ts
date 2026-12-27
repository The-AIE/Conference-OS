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
  /** Ownership covers only the declared columns; the containing row remains LINKED. */
  ownedColumns?: readonly string[];
  /**
   * Required when a selector is a foreign key to another model.
   * Names why that key is the subject's own record.
   */
  ownershipJustification?: string;
  /** Explicit record-anchor fields establishing ownership; never inferred from prose. */
  ownedVia?: readonly string[];
  email?: readonly string[];
  /** Each partition requires its own current mailbox; no parent or other side grants it. */
  mailboxPartitions?: ReadonlyArray<{ email: string; fields: readonly string[] }>;
  phone?: readonly string[];
  /** Scalar-list columns matched with Prisma `has` (exact normalized value). */
  emailList?: readonly string[];
  /** Optional third and fourth entries must both be nonempty: a kind column and its required value. Discovery rejects incomplete pairs. */
  id?: ReadonlyArray<readonly [string, AnchorName, string?, string?]>;
  redact: Readonly<Record<string, RedactOp>>;
  /** Indexed `actorId` lookup (verified Clerk id or requested mailbox). */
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
  DirectoryConnection: ['source', 'createdAt'],
  MessageBlock: ['createdAt'],
  Session: ['speakerName', 'speakerTitle', 'speakerCompany', 'speakerBio', 'speakerPhoto', 'speakerXHandle', 'speakerLinkedin'],
  SessionSpeaker: ['id', 'name', 'title', 'company', 'imageUrl', 'linkedinUrl', 'bio', 'displayOrder'],
  UserBadge: ['id', 'awardedAt'],
  KarmaLedgerEntry: ['id', 'points', 'createdAt'],
  McpOAuthAuthorizationCode: ['id', 'expiresAt', 'usedAt', 'createdAt'],
  Event: ['id', 'name', 'slug', 'description', 'supportEmail', 'status', 'startDate', 'endDate', 'timezone'],
  Organization: ['id', 'name', 'tagline', 'location', 'legalEntityName', 'contactEmail', 'createdAt', 'updatedAt'],
  GroupOrder: ['id', 'purchaserFirstName', 'purchaserLastName', 'purchaserEmail', 'quantity', 'unitPriceCents', 'amountCents', 'currency', 'paymentMethod', 'paymentStatus', 'status', 'claimExpiresAt', 'paidAt', 'createdAt', 'updatedAt'],
  SpeakerApplicant: ['id', 'emailNorm', 'firstName', 'lastName', 'organization', 'jobTitle', 'linkedinUrl', 'outreachOptIn', 'disposition', 'notes', 'firstSeenAt', 'lastSeenAt'],
  SupportChat: ['id', 'visitorEmail', 'visitorName', 'escalated', 'escalatedAt', 'flagged', 'flagReason', 'resolvedAt', 'topic', 'sentiment', 'createdAt', 'updatedAt'],
  NewsletterSubscriber: ['id', 'email', 'source', 'createdAt'], BroadcastRecipient: ['id', 'name', 'email', 'phone', 'channel', 'status', 'error', 'createdAt'],
  VolunteerSignup: ['id', 'name', 'email', 'phone', 'notes', 'status', 'createdAt', 'updatedAt'], SessionSignup: ['id', 'name', 'email', 'status', 'createdAt', 'updatedAt'],
  SponsorCompTicket: ['id', 'assigneeName', 'assigneeEmail', 'lastSentAt', 'claimedByEmail', 'status', 'createdAt', 'updatedAt'], CfpReviewer: ['id', 'email', 'name', 'status', 'inviteSentAt', 'createdAt', 'updatedAt'],
  EulaAcceptance: ['id', 'version', 'acceptedByEmail', 'ipAddress', 'acceptedAt', 'createdAt'],
  BugReport: ['id', 'title', 'description', 'pageContext', 'reporterName', 'reporterEmail', 'status', 'type', 'severity', 'createdAt', 'updatedAt'],
  AttendeeConsent: ['id', 'attendeeEmail', 'purpose', 'consentText', 'consentVersion', 'granted', 'scope', 'sourceIp', 'grantedAt', 'withdrawnAt', 'createdAt', 'updatedAt'],
  CommPreference: ['id', 'email', 'phone', 'channel', 'category', 'optedIn', 'createdAt', 'updatedAt'],
  Invitee: ['id', 'email', 'name', 'status', 'invitedAt', 'openedAt', 'registeredAt', 'suppressed', 'createdAt', 'updatedAt'],
  CrmContact: ['id', 'email', 'firstName', 'lastName', 'phone', 'companyName', 'jobTitle', 'source', 'isProspect', 'tags', 'roleHints', 'createdAt', 'updatedAt'],
  CrmContactEnrichment: ['id', 'companyName', 'jobTitle', 'linkedInUrl', 'companySize', 'industry', 'provider', 'fetchedAt', 'confidence', 'createdAt', 'updatedAt'],
  CrmContactLink: ['id', 'subjectKind', 'createdAt'], PushSubscription: ['id', 'email', 'userAgent', 'createdAt', 'updatedAt'],
  EventMember: ['id', 'email', 'role', 'status', 'createdAt', 'updatedAt'], CeProgramRole: ['id', 'role', 'email', 'name', 'createdAt', 'updatedAt'],
  SupportCase: ['id', 'fromEmail', 'fromName', 'csatScore', 'csatComment'],
  SupportCaseParticipant: ['id', 'email', 'name', 'source', 'createdAt'],
  MediaRegistration: ['id', 'firstName', 'lastName', 'email', 'outlet', 'roleTitle', 'portfolioUrl', 'coverageIntent', 'datesAttending', 'status', 'reviewNotes', 'revokedAt', 'createdAt', 'updatedAt'],
  Lead: ['id', 'source', 'firstName', 'lastName', 'email', 'companyName', 'jobTitle', 'capturedAt'], OrgPartnerContact: ['id', 'name', 'email', 'role', 'isPrimary', 'createdAt', 'updatedAt'],
  CommunityPartnerOrganizer: ['id', 'name', 'email', 'deliveryState', 'createdAt', 'updatedAt'], PartnerOnboardingInvite: ['id', 'email', 'status', 'wizardStep', 'expiresAt', 'redeemedAt', 'revokedAt', 'completedAt', 'createdAt', 'updatedAt'],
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
const CHECKIN_ASSIGNMENT_RETENTION = 'CONFIG: Event check-in assignments retain immutable staff and organizer actor IDs as access-control and audit configuration. Subject erasure and export leave these grants unchanged; organizers revoke access explicitly.';
export const KNOWN_LIMITS = [
  CHECKIN_ASSIGNMENT_RETENTION,
  'Export reads use one RepeatableRead database snapshot with a 60-second timeout, so ownership checks and dependent rows describe the same point in time. Concurrent erasure confirmations for the same email compete for a unique keyed claim. Terminal states release it; a retry retires claims idle for more than 15 minutes as FAILED with an audit receipt before proceeding. Already-existing requests with older plaintext subjects are checked too. Older app versions do not populate the claim: pause erasure and export entry points and drain old invocations before rollout or rollback; mixed-version concurrency is not protected.',
  'Sponsor is a linked/multi-person row — #421. It is a company record: clerkUserId binds the first onboarding invite redeemer, who may differ from the embedded contact. Sponsor is neither erased nor exported.',
  'Clerk accounts and copies held by Stripe, Beehiiv, Resend, or any other processor outside this database are not erased.',
  'EventTestimonial stores a public author name and quote but no email, Clerk id, or registration id. Matching on the name alone would redact a different person, so the model is exempt.',
  'A name is not an identifier. Discovery and erasure do not select a row from a name, and erasure does not replace a name inside free text or JSON. Shared-payload export keeps exact subject identifiers and validated ISO timestamps under date keys; context keys do not authorize arbitrary values. Other payload leaves are masked. Subject-authored text can retain third-party details, including name-only mentions tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
  'SupportCaseParticipant is matched by the participant email only. Another person on the same support case is not exported or erased unless that person\'s own email is the requested address.',
  'Linked and multi-person rows are not erased or exported except for explicit owned-column policies (Session primary-speaker profile, DirectoryConnection initiating side, and MessageBlock blocker side). That includes AttendeeMessage, Broadcast, CfpReviewRecusal, CfpScore, CfpSubmissionNote, CrmActivity, CrmContactCollision, CrmNote, CrmTask, PromoterReport, Referral, SupportCaseMessage, SupportCaseNote, SupportMessage, and UnroutedInboundEmail. Each is a linked/multi-person row — #421. A coverage entry may select through a foreign key only when it is marked owned and the justification names why that key is the subject\'s own record.',
  'DirectoryConnection and MessageBlock remain LINKED and are never erased: deleting an edge would alter shared contact access or restore unwanted messages. Export includes only source/createdAt for outgoing connections and createdAt for blocks initiated by the subject, selected by their own registration id. Peer ids, incoming edges and other people’s private blocks are excluded.',
  'Person-reference columns are classified individually across owned, linked and configuration rows. Existing registration/account association keys remain retained links, and staff reviewer, assignee, inviter and fulfiller ids remain CONFIG/operator-audit evidence; they are not cleared or exported by the coverage policies. PERSON_REFERENCE_EXEMPTIONS enumerates each retained column and its reason, including primary erasure and ledger rows.',
  'Configuration is never subject data. Event, Organization, QueueRoutingRule, and site/install settings are catalogued CONFIG and are excluded from erase and export. Erasing an address that is Event.supportEmail or Organization.contactEmail leaves that operational column unchanged. Event.earlyAccessEmails is the same class of install configuration.',
  'Free-text email boundaries recognize ASCII mailbox characters only so addresses adjoining Unicode prose can match. An ASCII subject can match inside a different SMTPUTF8 mailbox: subject ada@example.com matches inside 李ada@example.com. A Unicode mailbox subject can also match inside a longer Unicode address; free-text discovery and rewriting cannot distinguish these collisions from prose adjacency. Whole-column email ownership still uses exact normalized equality.',
  'Receipt indexing uses ASCII tokens of at most 254 bytes independent of database locale. Unicode-only mailboxes have no ASCII token and scan only allowlisted process receipts, followed by the same exact email ownership check.',
  'Identifiers are not discovered from data rows. The subject set is fixed at the start: the requested email, the Clerk user id of the account whose verified email equals that address, and a phone only when the request supplies one. The Clerk id comes from the identity provider, not from a clerkUserId column on an email-matched row. Copied identity rows additionally require an owned registration or CFP parent and a matching pre-erasure parent email. Those parent emails are bounded in-memory ownership evidence, not additional global selectors. Discovery uses the fixed identity and these owned-parent selectors. Ordinary logs do not scan DomainEvent.payload or AuditLog.diff. Legacy erasure, export, and watchdog process receipts are the exception: a partial GIN index restricted to the four DSAR receipt actions searches tokenized receipt fields for the requested email, then exact email ownership is rechecked regardless of actor. Person identifiers do not grow from data rows. A phone or Clerk id stored on a matched row is not added to the set. The ids of the subject\'s own Registration, CfpSubmission, VolunteerProfile, rows matched by that fixed email, request-supplied phone, or verified Clerk id, plus CrmContact rows matched by the requested email or a REGISTRATION link to an owned registration with matching copied email, select owned catalog entries keyed by those ids. Those record ids are not new person identifiers. A CRM registration link establishes contact ownership only with the parent-email match; other linked or multi-person rows do not expand ownership. DomainEvent is selected by an exact indexed actorId match when that actor is the verified Clerk id or the requested email. AuditLog is selected by an exact indexed actorId match on the same terms. actorId is an id, not an email column. An ordinary log whose actor is not the subject is left even when the JSON names the subject; the indexed process-receipt search only identifies matching plaintext emails for rewriting.',
  'Writes use up to three Serializable passes after indexed discovery, each with a 60-second timeout. Post-commit verification uses one RepeatableRead snapshot for primary rows, dependent answers, coverage, and rediscovered ledger rows. It includes answers on previously erased registrations. New data committed after that snapshot requires another erasure; completion is evidence about the snapshot, not a permanent write barrier. Each write pass and completion checks that the request still owns its PROCESSING claim. A timed-out pass rolls back and the request is FAILED; earlier committed passes remain applied. A re-run is safe and idempotent. Erasure, export, and watchdog process receipts are retained even when their actor is the subject.',
  'Scalar-list email columns are matched with Prisma has against the normalized lookup values. A list entry that differs only by case and is the row\'s only identifier is not selected.',
  'Clerk-only UserBadge, KarmaLedgerEntry and McpOAuthAuthorizationCode rows are owned and selected by the verified Clerk id; credentials and internal account identifiers are excluded from exports.',
  'Session remains LINKED. Only speakerName, speakerTitle, speakerCompany, speakerBio, speakerPhoto, speakerXHandle, speakerLinkedin and the speakerClerkUserId link are cleared on a verified primary-speaker Clerk match; export includes only the seven profile columns. Shared session content and unlinked speakers remain unchanged. SupportCase requester feedback (csatComment) is cleared and exported with csatScore; its csatToken is replaced and never exported.',
  'SessionSpeaker rows without a verified Clerk link have only display identity and cannot safely be selected by name. They are left unchanged; linked speaker rows are selected by exact Clerk id.',
  'Volunteer waiver acceptance still refuses erasure until manual review. That evidence is not anonymized by this path.',
  'Export does not rewrite historical ledger rows. Erasure performs its separately verified ledger cleanup; keyed export requests and audit receipts describe only the current invocation.',
  'DirectoryConnectToken is an opaque capability. Erasure deactivates it and replaces the token when the row is selected. The schema name detector does not see it; the coverage list and its behavior test do. TicketInvoice accessToken capabilities remain valid after erasure because invoices are retained shared financial evidence and an order relation alone does not identify the sole holder. Existing links still resolve the current retained invoice and billing data; invoice tokens are not exported. Revocation requires a separate authorized invoice-access decision.',
  'Phone matching requires at least seven normalized digits in the request. Punctuation does not count. Digit equality and NANP equivalents use indexed lookup; a leading 00 international prefix is removed after punctuation (0044 and +44 match), and leading %2B/%2b is decoded as plus. A 10-digit subject matches the same number prefixed with 1. Only an 11-digit subject explicitly supplied with +1 or %2B1 is also matched against its 10-digit national form when that form is unchanged by normalization; a bare 11-digit subject starting with 1 is never reduced. This directional rule applies to whole-column lookup, free text, and JSON. Other country codes and trunk prefixes are not inferred. Shared or recycled numbers require requester verification. Phone-only CRM matches do not seed dependent enrichment or link ownership. Phone columns on a row selected by email are still cleared.',
  'Free-text and JSON phone matching preserves compact ASCII + and %2B/%2b country-prefix boundaries unless preceded by ASCII token glue. Run-level foreign-number protection requires an ASCII + or %2B/%2b directly attached to an all-ASCII first digit group. Spaced pluses, full-width ＋ and mixed-width calling-code groups cannot suppress a following subject span. Unsupported codes and four-or-more-digit first groups cannot hide a subject span that the original ASCII matcher erases. Ambiguous short groups such as + 2 and + 12 cannot hide a following subject span. Spaced pluses do not gain protection from preceding whitespace, punctuation, symbols, private-use characters, letters, marks or controls (including BOM). Full-width digits, hyphens, periods and parentheses, Unicode hyphen, en dash and minus sign are recognized in free text and JSON; whole-column lookup still uses ASCII digits. ASCII spans retain their original boundaries beside full-width digits and every recognized Unicode separator. Unicode punctuation joins complete digit groups without discarding intervening full-width groups: subject 1234567 leaves ５５５－123－4567 and ５５５．123．4567 unchanged. Original ASCII matches remain eligible across width transitions and Unicode punctuation: subject 1234567 turns +44 ５５５ 123 4567 into +44 ５５５ [redacted]. Foreign-number protection is evaluated once per candidate within its tokenizer view and cannot suppress a match in the original ASCII view. A following ASCII subject remains eligible even after a supported, unsupported, short, zero, or four-or-more-digit prefix. A glued full-width plus keeps subject digits eligible after ASCII token glue, including full-width subject digits. Foreign-prefix protection ends at raw digit 15 within each view; candidates ending after it still use the existing boundary rules. Longer all-full-width groups remain intact. Subject 5551234567 leaves +44 555 123 4567 and %2B44 555 123 4567 unchanged, including after a line break; spaced plus prefixes do not protect the local span. Spaced prefixes remain outside replacement spans: + 1 555 123 4567 becomes + [redacted]. A spaced plus attached to any non-whitespace text does not suppress a following subject phone. Line breaks do not join a prefix to its digits or join digit groups, avoiding combinations across unrelated lines; review multiline values separately. Such a group blocks subsequent starts only while its digits through the candidate end total at most 15; beyond that, whitespace or parentheses permit subsequent starts. Leading 00 is canonicalized within a tested span but never blocks subsequent starts. Erasure recall takes priority: subject 5551234567 redacts the local span in 0044 555 123 4567 but leaves +44 555 123 4567 unchanged. NANP leading 1 is the exception: +1 555 123 4567, +15551234567, 1-555-123-4567, 1 555 123 4567, 1 (555) 123-4567, and %2B15551234567 all match subject 5551234567; subject +15551234567 or %2B15551234567 also matches 555-123-4567, while bare subject 15551234567 does not. A literal (0) group directly after an explicit country-code group is optional for matching: both the international sequence without that zero and the literal sequence including it can match. Thus +44 (0) 20 7946 0958 matches 442079460958 or 4402079460958, including spaced or full-width plus forms. Whole-column phone lookup compares canonical digits with only the same NANP leading-1 equivalence. Whole-column phone lookup does not recognize extensions: 555-123-4567x2 does not match subject 5551234567. In free text and JSON only, numeric attached x/ext phone extensions accept ASCII and full-width digits and are redacted with the base number: 555-123-4567x２ becomes [redacted]. Spaced extensions are not consumed: 555-123-4567 x5551234567 becomes [redacted] x5551234567 and retains the second copy. Free text cannot distinguish an extension from an identically shaped product code: SKU 1234567x2 is redacted for subject phone 1234567. Full-width letters bound ASCII subject spans but remain token glue around folded full-width digit spans, preserving full-width alphanumeric identifiers. Full-width extension letters are not consumed. ASCII token boundaries, including hash and underscore, remain unchanged.',
  'Ordinary AuditLog and DomainEvent rows require an exact actorId match. Ordinary staff logs remain unchanged when only entityId or payload mentions the subject. Allowlisted data_subject process receipts are the exception: matching subject emails in receipt fields are discovered and rewritten even when the actor is staff. Tracked in https://github.com/The-AIE/Conference-OS/issues/421.',
] as const;
function linkedRow(because: string): string {
  return `linked/multi-person row — #421. ${because}`;
}
export const PII_EXEMPTIONS: Readonly<Record<string, string>> = {
  EventCheckinAssignment: CHECKIN_ASSIGNMENT_RETENTION,
  PageView: linkedRow('Browser-scoped telemetry can span multiple people on a shared device. A registration attributionVisitorId does not establish exclusive ownership; erasure and export leave the telemetry unchanged.'),
  TicketInvoice: 'LINKED: invoice sequence and issue metadata belong to retained financial evidence. Its accessToken is a bearer capability retained with that shared invoice, so existing invoice links remain usable after subject erasure. A ticket order can contain different purchaser and billing parties; its relation alone does not establish single-person ownership, and rotating the capability would revoke access for those other parties. The token is excluded from subject export.',
  WebhookSubscription: 'CONFIG: eventNames lists subscribed domain-event types, not personal names; the endpoint and signing secret configure shared delivery and are excluded from subject erasure and export.',
  DirectoryConnection: linkedRow('A directed edge links two people. Only the initiating subject side (source and createdAt) is exported via fromRegistrationId; peer identity and incoming edges are excluded. Erasure preserves the edge because removing it changes shared contact access.'),
  MessageBlock: linkedRow('A private block links two people. Only the blocker subject side (createdAt) is exported via blockerRegistrationId; blocked identity and incoming blocks are excluded. Erasure preserves this safety preference so it cannot restore unwanted inbound messages.'),
  SponsorBenefitStatus: 'CONFIG/operator-audit: completedBy records the staff or sponsor operator completing a shared entitlement; it is administrative provenance, not subject profile data.',
  SponsorEntitlementSource: 'CONFIG/operator-audit: approvedByUserId records the organizer who approved an event sponsorship exception. Preserve this administrative provenance.',
  SponsorInventoryCommitment: 'CONFIG/operator-audit: updatedBy records the operator changing shared sponsorship inventory; it is administrative provenance, not subject profile data.',
  RevenueTarget: 'CONFIG/operator-audit: updatedBy records the operator changing shared event revenue planning; it is administrative provenance, not subject profile data.',
  VolunteerWaiverVersion: 'CONFIG/operator-audit: createdById and approvedById record staff authoring and approving a shared legal waiver version; they are retained provenance, not subject profile data.',
  AdAssetSet: 'CONFIG/operator-audit: createdBy records the operator generating shared advertising assets; it is retained administrative provenance, not subject profile data.',
  EmbedConfig: 'CONFIG/operator-audit: createdBy records the operator configuring a shared embed; it is retained administrative provenance, not subject profile data.',
  DisposableDatabaseStamp: 'CONFIG/operator-audit: stampedBy identifies the operator authorizing a disposable development database; this safety marker is installation provenance, not subject profile data.',
  MediaResourceFile: 'CONFIG: filename labels a shared event media resource, not a verified person; file names alone cannot establish subject ownership.',
  Post: linkedRow('Published editorial content carries an author display name but no verified subject identifier; selecting by a shared name could erase another author or shared article.'),
  OffsiteEvent: 'CONFIG: locationName identifies an offsite venue, not a person; shared event configuration is excluded from subject erasure and export.',
  CeProviderApproval: 'CONFIG: bodyName and providerLegalName identify an accrediting body and provider organization; shared program approval is not a personal record.',
  McpOAuthClient: 'CONFIG: clientName labels an OAuth application, not a person; shared client credentials and redirects are excluded from subject erasure and export.',
  SessionPullQuote: linkedRow('A public quotation and speakerName are shared session content without a subject identifier; selecting by display name could affect another person.'),
  EventSponsor: linkedRow('An organization sponsorship joins the sponsor company to an event with shared contracts, benefits and business notes; no contact owns this row.'),
  SiteIntegrationSettings: 'CONFIG: Provider enablement flags and integration settings configure the installation, not an individual person. Excluded from subject erasure and export.',
  Venue: 'CONFIG: Venue name identifies a location, not a person. Excluded from subject erasure and export.',
  Room: 'CONFIG: Room name identifies a room in a venue, not a person. Excluded from subject erasure and export.',
  TicketType: 'CONFIG: Ticket product names and pricing describe event configuration. Excluded from subject erasure and export.',
  CfpCommunicationSettings: 'CONFIG: The updater Clerk id records administrative provenance for shared CFP communication settings. Excluded from subject erasure and export.',
  Track: 'CONFIG: Track names describe program categories, not people. Excluded from subject erasure and export.',
  SponsorTier: 'CONFIG: Tier names describe sponsorship products, not people. Excluded from subject erasure and export.',
  SponsorBenefit: 'CONFIG: Benefit names describe sponsorship entitlements, not people. Excluded from subject erasure and export.',
  SponsorAddOn: 'CONFIG: Add-on names describe sponsorship products, not people. Excluded from subject erasure and export.',
  ApiKey: 'CONFIG: Key names label organization API credentials; subject discovery must not revoke shared service access. Excluded from subject erasure and export.',
  ExpenseCategory: 'CONFIG: Category names classify event expenses, not people. Excluded from subject erasure and export.',
  VenueBoothLayout: 'CONFIG: Layout names describe shared floor plans, not people. Excluded from subject erasure and export.',
  Badge: 'CONFIG: Badge names describe award definitions, not their recipients. Excluded from subject erasure and export.',
  InviteList: 'CONFIG: List names describe shared invitation audiences, not one recipient. Excluded from subject erasure and export.',
  SavedSegment: 'CONFIG: Segment names and filters configure shared audiences, not one person. Excluded from subject erasure and export.',
  CrmPipeline: 'CONFIG: Pipeline names configure shared sales workflows, not people. Excluded from subject erasure and export.',
  CrmPipelineStageDef: 'CONFIG: Stage names configure shared sales workflows, not people. Excluded from subject erasure and export.',
  CrmTag: 'CONFIG: Tag names classify contacts, not individual people. Excluded from subject erasure and export.',
  LinkedInMarketingConnection: 'CONFIG: The connectedByClerkId is administrative provenance for organization marketing credentials. Excluded from subject erasure and export.',
  LinkedInAdCampaign: 'CONFIG: Campaign names and provider ids describe shared advertisements; the creator Clerk id is administrative provenance. Excluded from subject erasure and export.',
  MetaMarketingConnection: 'CONFIG: The connectedByClerkId is administrative provenance for organization advertising credentials. Excluded from subject erasure and export.',
  MetaAdCampaign: 'CONFIG: Campaign names describe shared advertisements; the creator Clerk id is administrative provenance. Excluded from subject erasure and export.',
  GoogleAdsConnection: 'CONFIG: The connectedByClerkId is administrative provenance for organization advertising credentials. Excluded from subject erasure and export.',
  GoogleAdsCampaign: 'CONFIG: Campaign names describe shared advertisements; the creator Clerk id is administrative provenance. Excluded from subject erasure and export.',
  GoogleAdsAdGroup: 'CONFIG: Ad group names configure shared advertisements, not people. Excluded from subject erasure and export.',
  AdminClaim: 'CONFIG: The claimant Clerk id is installation ownership evidence; erasure cannot release the administrator claim. Excluded from subject erasure and export.',
  CeProgram: 'CONFIG: Program names describe continuing education configuration, not people. Excluded from subject erasure and export.',
  SupportQueue: 'CONFIG: Queue names describe shared support routing, not people. Excluded from subject erasure and export.',
  SupportSavedView: 'CONFIG: Names, owner Clerk ids and filters configure organizer queue views that may be shared. Excluded from subject erasure and export.',
  CrmDeliverableTemplate: 'CONFIG: Template names configure shared partner deliverables, not people. Excluded from subject erasure and export.',
  ProjectTemplate: 'CONFIG: Template names and creator provenance configure reusable shared project plans. Excluded from subject erasure and export.',
  EventAttendeeOrganization: 'CONFIG: Company names and logos are public organization display configuration, not contact records. Excluded from subject erasure and export.',
  AffiliateOrganization: linkedRow('Company record with several OrgPartnerContact rows; its quota and partnership notes belong to the organization. Excluded from subject erasure and export.'),
  Vendor: linkedRow('Company record with embedded contact details and shared quotes, expenses and business notes. Excluded from subject erasure and export.'),
  CommunityPartnerApplication: linkedRow('Group details and the reviewer decision are shared application records. Export and erase each organizer separately through CommunityPartnerOrganizer.'),
  PartnerPage: linkedRow('Public page content for a partner organization, shared by its organizers and the event team. The editor, publisher and withdrawer ids are attribution on that shared record. Excluded from subject erasure and export.'),
  MediaPartnerApplication: linkedRow('Organization application with shared publication, CTA and review content; the embedded contact is not the organization. Excluded from subject erasure and export.'),
  Session: linkedRow('Program session can have several speakers; only the catalogued primary-speaker columns are owned when speakerClerkUserId matches the verified subject. Shared title, description, organizer-authored speakerBlurb and all other session content remain excluded from subject erasure and export.'),
  VolunteerWaiverAcceptance: linkedRow('Signed waiver evidence links a volunteer to a versioned legal document; erasure is blocked for manual review, preserving typedName and textSnapshot. Excluded from subject erasure and export.'),
  MessageReport: linkedRow('Moderation evidence links reporter, message and resolver; a resolver Clerk id does not confer ownership. Excluded from subject erasure and export.'),
  SessionAttendanceEvidence: linkedRow('Attendance evidence links attendee and recording staff; the recorder Clerk id is not the attendee. Excluded from subject erasure and export.'),
  AttendanceException: linkedRow('Attendance exception links attendee and resolving staff; resolver identity does not confer ownership. Excluded from subject erasure and export.'),
  SupportCaseViewer: linkedRow('Presence joins a staff viewer to a shared case; it is not the requesting visitor identity. Excluded from subject erasure and export.'),
  CrmDeliverable: linkedRow('Partner deliverables and their names describe shared organization obligations, not one contact. Excluded from subject erasure and export.'), CrmDeliverableRevision: linkedRow('Sponsor deliverable submissions belong to the sponsorship, not one contact. Payload names and emails are organization submission content. The submitter Clerk id is attribution. Excluded from subject erasure and export.'),
  Project: linkedRow('Shared organizer project contains several participants; creator identity does not confer subject ownership. Excluded from subject erasure and export.'),
  ProjectMilestone: linkedRow('Named milestone is part of a shared project, not a personal profile. Excluded from subject erasure and export.'),
  ProjectTask: linkedRow('Task names creator and assignee and contains shared project content. Excluded from subject erasure and export.'),
  ProjectTaskNote: linkedRow('Author Clerk id and mentionedClerkIds identify the writer and mentioned participants on a shared task. Neither establishes ownership of the multi-person note. Excluded from subject erasure and export.'),
  ProjectTaskAttachment: linkedRow('Uploader Clerk id identifies staff attaching shared project material, potentially about other participants. Excluded from subject erasure and export.'),
  EventPlan: linkedRow('Plan names creator and approver and contains shared event operational content. Excluded from subject erasure and export.'),
  EventPlanFigure: linkedRow('Acknowledgement identity links staff to a shared event plan figure, not a personal profile. Excluded from subject erasure and export.'),
  EventPlanDocument: linkedRow('Generated-by Clerk id is provenance for a shared event plan document. Excluded from subject erasure and export.'),
  BoothStaffToken: linkedRow('Issuer user id identifies the organizer issuing shared booth staff credentials, not the credential holder. Excluded from subject erasure and export.'),
  Sponsor: 'Sponsor is a linked/multi-person row — #421. It is a company record: clerkUserId binds the first onboarding invite redeemer, who may differ from the embedded contact. Sponsor is neither erased nor exported.',
  EventTestimonial:
    'Public author name and quote with no email, Clerk id, or registration id. A shared display name would redact the wrong person, so this row is exempt until the model has a subject key.',
  AttendeeMessage: linkedRow('One message row names both the sender and the recipient, so erasure and export leave the row unchanged.'),
  Broadcast: linkedRow('A broadcast body and audience name many recipients, so erasure and export leave the row unchanged.'),
  CfpReviewRecusal: linkedRow(
    'A recusal is a reviewer\'s note on someone else\'s submission, so erasure and export leave the row unchanged.',
  ),
  CfpScore: linkedRow(
    'A score is a reviewer\'s judgment of someone else\'s submission, so erasure and export leave the row unchanged.',
  ),
  CfpSubmissionNote: linkedRow('A note is reached through the submission id and may be written by another person, so erasure and export leave the row unchanged.'),
  CrmActivity: linkedRow(
    'Activity is reached through another record\'s id and can name more than one person, so erasure and export leave the row unchanged.',
  ),
  CrmContactCollision: linkedRow('A collision stores the existing contact and the incoming person together, so erasure and export leave both sides unchanged.'),
  CrmNote: linkedRow(
    'A note is reached through another record\'s id and may be written by someone else, so erasure and export leave the row unchanged.',
  ),
  CrmTask: linkedRow(
    'A task is reached through another record\'s id and may describe someone else, so erasure and export leave the row unchanged.',
  ),
  PromoterReport: linkedRow('A promoter report payload can list many people, so erasure and export leave the row unchanged.'),
  Referral: linkedRow(
    'A referral is the referrer\'s link rather than the referred person\'s own record, so erasure and export leave the row unchanged.',
  ),
  SupportCaseMessage: linkedRow('Case content can quote or address another person, so erasure and export leave the message unchanged.'),
  SupportCaseNote: linkedRow('A case note is content on a shared case and may be written by someone else, so erasure and export leave the row unchanged.'),
  SupportMessage: linkedRow('A chat message is reached through the chat id and can be written by someone other than the visitor, so erasure and export leave the row unchanged.'),
  UnroutedInboundEmail: linkedRow('One inbound row names both the sender and the recipient, so erasure and export leave the row unchanged.'),
  BadgeToken: 'CONFIG/capability-reference: Opaque revocable badge credential (jti, keyId) with no contact fields; registration deletion cascades removal, and replacedById links only to a successor BadgeToken. Excluded from subject erasure and export.',
  EventSponsorRep: linkedRow('Company sponsor-rep membership links a signed-in Clerk user to an EventSponsor with admin and removal provenance and no contact fields; excluded from subject erasure and export.'),
  BadgeScanDisclosure: linkedRow('Audit disclosure links scanner, sponsor company, and optionally scanned registration with no contact fields; retained as disclosure evidence across registration removal and excluded from subject erasure and export.'),
};
/** Field-level decisions for token detection; new fields do not inherit these exceptions. */
export const PII_FIELD_CLASSIFICATIONS: Readonly<Record<string, string>> = {
  "EventCheckinAssignment.userId": CHECKIN_ASSIGNMENT_RETENTION,
  'Broadcast.emailSent': 'CONFIG: Aggregate email delivery count for the broadcast, with no individual recipient identity.',
  'Broadcast.smsSent': 'CONFIG: Aggregate SMS delivery count for the broadcast, with no individual recipient identity.',
  'SponsorTier.emailMailings': 'CONFIG: Number of promotional mailings included in a sponsorship tier, not recipient contact data.',
  'Registration.emailVerifiedAt': 'OWNED/retained-provenance: The registration retains the email verification timestamp as verification evidence; erasure clears the mailbox and verification capability, not this timestamp.',
  'Registration.emailVerifyExpiresAt': 'OWNED: The primary registration write clears the email verification expiry together with the subject verification token hash.',
  'Registration.phoneVerifiedAt': 'OWNED/retained-provenance: The registration retains the phone verification timestamp as verification evidence; erasure clears the phone and verification capability, not this timestamp.',
  'Registration.phoneVerifyExpiresAt': 'OWNED: The primary registration write clears the phone verification expiry together with the subject verification code hash.',
  'Registration.smsConsentAt': 'OWNED/retained-provenance: The registration retains the SMS consent timestamp as consent evidence alongside its acquisition source; it is not a phone ownership selector.',
  'Broadcast.smsBody': 'LINKED: Broadcast content is shared across recipients and can mention other people; recipient erasure retains this message body.',
  'EulaAcceptance.ipAddress': 'OWNED/cleared: The subject acceptance record clears its IP address under the existing coverage policy and includes the field in export.',
  'OffsiteEvent.address': 'CONFIG: This is the shared event location address, not an attendee address; subject erasure and export leave it unchanged.',
  'Registration.smsConsentSource': 'OWNED/retained-provenance: The registration retains the SMS consent acquisition source as consent evidence; it is not a phone selector or an exported contact field.',
  'SessionReview.smsMessageId': 'OWNED/retained-provenance: This provider SMS message identifier stays with the review as delivery provenance; erasure clears the reviewer name and comment, not this identifier.',
  'SupportQueue.inboundAddress': 'CONFIG: This operational mailbox routes incoming support messages for the shared queue; it is not a subject ownership selector.',
  'TicketOrder.billingAddress': 'OWNED: The primary ticket-order write clears the subject billing address under the existing field contract.',
  'Venue.address': 'CONFIG: This address identifies the shared conference venue location; it is excluded from subject erasure and export.',
  'Venue.name': PII_EXEMPTIONS.Venue!,
  'Room.name': PII_EXEMPTIONS.Room!,
  'TicketType.name': PII_EXEMPTIONS.TicketType!,
  'Track.name': PII_EXEMPTIONS.Track!,
  'SponsorTier.name': PII_EXEMPTIONS.SponsorTier!,
  'SponsorBenefit.name': PII_EXEMPTIONS.SponsorBenefit!,
  'SponsorAddOn.name': PII_EXEMPTIONS.SponsorAddOn!,
  'ApiKey.name': PII_EXEMPTIONS.ApiKey!,
  'WebhookSubscription.eventNames': PII_EXEMPTIONS.WebhookSubscription!,
  'ExpenseCategory.name': PII_EXEMPTIONS.ExpenseCategory!,
  'VenueBoothLayout.name': PII_EXEMPTIONS.VenueBoothLayout!,
  'Badge.name': PII_EXEMPTIONS.Badge!,
  'InviteList.name': PII_EXEMPTIONS.InviteList!,
  'SavedSegment.name': PII_EXEMPTIONS.SavedSegment!,
  'OffsiteEvent.locationName': PII_EXEMPTIONS.OffsiteEvent!,
  'CrmPipeline.name': PII_EXEMPTIONS.CrmPipeline!,
  'CrmPipelineStageDef.name': PII_EXEMPTIONS.CrmPipelineStageDef!,
  'CrmTag.name': PII_EXEMPTIONS.CrmTag!,
  'LinkedInAdCampaign.name': PII_EXEMPTIONS.LinkedInAdCampaign!,
  'MetaAdCampaign.name': PII_EXEMPTIONS.MetaAdCampaign!,
  'GoogleAdsCampaign.name': PII_EXEMPTIONS.GoogleAdsCampaign!,
  'GoogleAdsAdGroup.name': PII_EXEMPTIONS.GoogleAdsAdGroup!,
  'CeProgram.name': PII_EXEMPTIONS.CeProgram!,
  'CeProviderApproval.bodyName': PII_EXEMPTIONS.CeProviderApproval!,
  'CeProviderApproval.providerLegalName': PII_EXEMPTIONS.CeProviderApproval!,
  'SupportQueue.name': PII_EXEMPTIONS.SupportQueue!,
  'SupportSavedView.name': PII_EXEMPTIONS.SupportSavedView!,
  'CrmDeliverableTemplate.name': PII_EXEMPTIONS.CrmDeliverableTemplate!,
  'ProjectTemplate.name': PII_EXEMPTIONS.ProjectTemplate!,
  'EventAttendeeOrganization.name': PII_EXEMPTIONS.EventAttendeeOrganization!,
  'McpOAuthClient.clientName': PII_EXEMPTIONS.McpOAuthClient!,
  'Event.name': 'CONFIG: The event title describes shared event configuration, not a person.',
  'Event.agentName': 'CONFIG: The support assistant persona is event branding, not an attendee identity.',
  'Event.agentAvatarUrl': 'CONFIG: The support assistant image is event branding, not a person profile photo.',
  'Organization.name': 'CONFIG: The installation organization name describes the shared business, not a contact.',
  'Organization.legalEntityName': 'CONFIG: The legal entity name identifies the shared business, not an individual contact.',
  'Organization.instagramUrl': 'CONFIG: This social profile belongs to the installation organization; subject erasure must preserve shared branding.',
  'Registration.emailVerifyTokenHash': 'OWNED: This subject verification-token digest is not an email address; the primary registration write policy clears it and it is never exported.',
  'Registration.phoneVerifyCodeHash': 'OWNED: This subject verification-code digest is not a phone number; the primary registration write policy clears it and it is never exported.',
  'Session.speakerBio': 'OWNED: The verified primary speaker owns this profile column within a LINKED session; the column policy clears and exports it without touching shared program content.',
  'Session.speakerPhoto': 'OWNED: The verified primary speaker owns this profile image within a LINKED session; the column policy clears and exports it without touching shared program content.',
  'Session.speakerXHandle': 'OWNED: The verified primary speaker owns this social handle within a LINKED session; the column policy clears and exports it without touching shared program content.',
  'Session.speakerLinkedin': 'OWNED: The verified primary speaker owns this social profile within a LINKED session; the column policy clears and exports it without touching shared program content.',
  'SupportCaseMessage.resendEmailId': 'LINKED: This provider message identifier belongs to a shared support conversation, not a mailbox address; it is retained with the message and excluded from subject export.',
};
/** Retained person references and broad-detector false positives, classified per column. */
export const PERSON_REFERENCE_EXEMPTIONS: Readonly<Record<string, string>> = {
  "EventCheckinAssignment.userId": CHECKIN_ASSIGNMENT_RETENTION,
  "EventCheckinAssignment.createdBy": CHECKIN_ASSIGNMENT_RETENTION,
  "EventCheckinAssignment.revokedBy": CHECKIN_ASSIGNMENT_RETENTION,
  'Registration.ticketOrderId': 'OWNED/retained-link: registration keeps its purchase association; the order can include a different billing party and is not an identity anchor.',
  'GroupOrder.ticketOrderId': 'OWNED/retained-link: group purchase retains its payment order association for accounting; the relation does not expand person ownership.',
  'TicketInvoice.ticketOrderId': PII_EXEMPTIONS.TicketInvoice!,
  'SpeakerApplicant.mergedIntoId': 'OWNED/retained-link: applicant merge history points to another applicant row and does not authorize following that row as a person identifier.',
  'CfpSubmission.applicantId': 'OWNED/retained-link: submission keeps its applicant association while declared contact fields are erased; this is not a discovery selector.',
  'CfpSubmissionNote.submissionId': PII_EXEMPTIONS.CfpSubmissionNote!,
  'CfpScore.submissionId': PII_EXEMPTIONS.CfpScore!,
  'CfpReviewRecusal.submissionId': PII_EXEMPTIONS.CfpReviewRecusal!,
  'SpeakerComm.cfpSubmissionId': 'OWNED/retained-link: recipient email establishes communication ownership; the related submission is retained and cannot widen the subject.',
  'VolunteerWaiverAcceptance.profileId': PII_EXEMPTIONS.VolunteerWaiverAcceptance!,
  'VolunteerBenefitGrant.profileId': 'OWNED/retained-link: the grant keeps its volunteer-profile association while primary erasure clears only the two declared snapshots.',
  'CrmContactCollision.contactId': PII_EXEMPTIONS.CrmContactCollision!,
  // Explicit columns inherit the whole-row LINKED or CONFIG reason; new columns still fail the guard.
  'CfpSubmissionNote.authorClerkId': PII_EXEMPTIONS.CfpSubmissionNote!,
  'CfpCommunicationSettings.updatedByClerkId': PII_EXEMPTIONS.CfpCommunicationSettings!,
  'CfpScore.reviewerClerkId': PII_EXEMPTIONS.CfpScore!,
  'CfpReviewRecusal.reviewerClerkId': PII_EXEMPTIONS.CfpReviewRecusal!,
  'CfpReviewRecusal.clearedByClerkId': PII_EXEMPTIONS.CfpReviewRecusal!,
  'SponsorBenefitStatus.completedBy': PII_EXEMPTIONS.SponsorBenefitStatus!,
  'SponsorEntitlementSource.approvedByUserId': PII_EXEMPTIONS.SponsorEntitlementSource!,
  'SponsorInventoryCommitment.updatedBy': PII_EXEMPTIONS.SponsorInventoryCommitment!,
  'Sponsor.clerkUserId': PII_EXEMPTIONS.Sponsor!,
  'ApiKey.createdBy': PII_EXEMPTIONS.ApiKey!,
  'Broadcast.createdBy': PII_EXEMPTIONS.Broadcast!,
  'RevenueTarget.updatedBy': PII_EXEMPTIONS.RevenueTarget!,
  'VolunteerWaiverVersion.createdById': PII_EXEMPTIONS.VolunteerWaiverVersion!,
  'VolunteerWaiverVersion.approvedById': PII_EXEMPTIONS.VolunteerWaiverVersion!,
  'Referral.referrerClerkId': PII_EXEMPTIONS.Referral!,
  'SavedSegment.createdBy': PII_EXEMPTIONS.SavedSegment!,
  'AttendeeMessage.fromRegistrationId': PII_EXEMPTIONS.AttendeeMessage!,
  'AttendeeMessage.toRegistrationId': PII_EXEMPTIONS.AttendeeMessage!,
  'DirectoryConnection.toRegistrationId': PII_EXEMPTIONS.DirectoryConnection!,
  'AdAssetSet.createdBy': PII_EXEMPTIONS.AdAssetSet!,
  'CrmContactCollision.resolvedByUserId': PII_EXEMPTIONS.CrmContactCollision!,
  'CrmNote.createdByClerkId': PII_EXEMPTIONS.CrmNote!,
  'CrmTask.createdByClerkId': PII_EXEMPTIONS.CrmTask!,
  'CrmActivity.actorClerkId': PII_EXEMPTIONS.CrmActivity!,
  'LinkedInMarketingConnection.connectedByClerkId': PII_EXEMPTIONS.LinkedInMarketingConnection!,
  'LinkedInAdCampaign.createdByClerkId': PII_EXEMPTIONS.LinkedInAdCampaign!,
  'MetaMarketingConnection.connectedByClerkId': PII_EXEMPTIONS.MetaMarketingConnection!,
  'MetaAdCampaign.createdByClerkId': PII_EXEMPTIONS.MetaAdCampaign!,
  'GoogleAdsConnection.connectedByClerkId': PII_EXEMPTIONS.GoogleAdsConnection!,
  'GoogleAdsCampaign.createdByClerkId': PII_EXEMPTIONS.GoogleAdsCampaign!,
  'MessageBlock.blockedRegistrationId': PII_EXEMPTIONS.MessageBlock!,
  'MessageReport.reporterRegistrationId': PII_EXEMPTIONS.MessageReport!,
  'MessageReport.reportedRegistrationId': PII_EXEMPTIONS.MessageReport!,
  'MessageReport.resolvedByClerkId': PII_EXEMPTIONS.MessageReport!,
  'AdminClaim.claimedByClerkId': PII_EXEMPTIONS.AdminClaim!,
  'EmbedConfig.createdBy': PII_EXEMPTIONS.EmbedConfig!,
  'SessionAttendanceEvidence.registrationId': PII_EXEMPTIONS.SessionAttendanceEvidence!,
  'SessionAttendanceEvidence.recordedByClerkId': PII_EXEMPTIONS.SessionAttendanceEvidence!,
  'SessionAttendanceEvidence.virtualRegistrationId': PII_EXEMPTIONS.SessionAttendanceEvidence!,
  'AttendanceException.registrationId': PII_EXEMPTIONS.AttendanceException!,
  'AttendanceException.resolvedByClerkId': PII_EXEMPTIONS.AttendanceException!,
  'SupportCaseNote.authorClerkId': PII_EXEMPTIONS.SupportCaseNote!,
  'SupportCaseNote.mentionedClerkIds': PII_EXEMPTIONS.SupportCaseNote!,
  'SupportSavedView.ownerClerkId': PII_EXEMPTIONS.SupportSavedView!,
  'SupportCaseViewer.clerkId': PII_EXEMPTIONS.SupportCaseViewer!,
  'Project.createdByClerkId': PII_EXEMPTIONS.Project!,
  'ProjectTask.assigneeClerkId': PII_EXEMPTIONS.ProjectTask!,
  'ProjectTask.createdByClerkId': PII_EXEMPTIONS.ProjectTask!,
  'ProjectTask.supersededById': 'CONFIG/relation: supersededById points to another shared project task, not a person; the broad ById detector intentionally requires this explicit non-person classification.',
  'ProjectTaskNote.authorClerkId': PII_EXEMPTIONS.ProjectTaskNote!, 'ProjectTaskNote.mentionedClerkIds': PII_EXEMPTIONS.ProjectTaskNote!,
  'ProjectTaskAttachment.uploadedByClerkId': PII_EXEMPTIONS.ProjectTaskAttachment!,
  'ProjectTemplate.createdByClerkId': PII_EXEMPTIONS.ProjectTemplate!,
  'EventPlan.ofRecordByClerkId': PII_EXEMPTIONS.EventPlan!, 'EventPlan.createdByClerkId': PII_EXEMPTIONS.EventPlan!,
  'EventPlanFigure.acknowledgedByClerkId': PII_EXEMPTIONS.EventPlanFigure!,
  'EventPlanDocument.generatedByClerkId': PII_EXEMPTIONS.EventPlanDocument!,
  'CommunityPartnerApplication.reviewedBy': PII_EXEMPTIONS.CommunityPartnerApplication!,
  'MediaPartnerApplication.reviewedBy': PII_EXEMPTIONS.MediaPartnerApplication!,
  'PartnerPage.publishedBy': PII_EXEMPTIONS.PartnerPage!, 'PartnerPage.withdrawnBy': PII_EXEMPTIONS.PartnerPage!, 'PartnerPage.updatedBy': PII_EXEMPTIONS.PartnerPage!, 'CrmDeliverableRevision.submittedBy': PII_EXEMPTIONS.CrmDeliverableRevision!,
  'BoothStaffToken.issuedByUserId': PII_EXEMPTIONS.BoothStaffToken!,
  'DisposableDatabaseStamp.stampedBy': PII_EXEMPTIONS.DisposableDatabaseStamp!,
  "Registration.clerkUserId": "OWNED/retained-link: the primary Registration account link survives anonymization for account association; primary erasure rewrites contact fields, not this identifier.",
  "RegistrationAnswer.registrationId": "OWNED/retained-link: the answer belongs to the subject registration; primary erasure clears value while retaining the relational key.",
  "GroupSeat.registrationId": "OWNED/retained-link: the claimed seat keeps its registration association and order accounting after inviteEmail is anonymized.",
  "ScholarshipApplication.reviewedBy": "CONFIG/operator-audit: reviewedBy records the staff decision maker on the application, not the applicant; retained as review provenance.",
  "ScholarshipApplication.registrationId": "OWNED/retained-link: the application keeps its issued registration association after applicant contact fields are anonymized.",
  "CfpSubmission.clerkUserId": "OWNED/retained-link: the primary submission account association survives anonymization; the primary erasure contract clears the submitted profile fields.",
  "SpeakerComm.triggeredBy": "CONFIG/operator-audit: triggeredBy records the operator sending the speaker communication, not its recipient; retained as delivery provenance.",
  "VirtualRegistration.registrationId": "OWNED/retained-link: the virtual registration retains its attendee registration association after primary contact erasure.",
  "BroadcastRecipient.registrationId": "OWNED/retained-link: the delivery record retains its registration association after recipient contact erasure; the key is not exported.",
  "VolunteerBenefitGrant.fulfilledById": "CONFIG/operator-audit: fulfilledById identifies the staff member fulfilling a benefit, not its volunteer recipient; retained as fulfillment evidence.",
  "SessionSignup.registrationId": "OWNED/retained-link: the signup retains its attendee registration association after contact erasure; the key is not exported.",
  "SponsorCompTicket.claimedByRegistrationId": "LINKED: the claimant can differ from the ticket invitee; erasing the invitee must not rewrite or export another person’s registration key.",
  "CfpReviewer.invitedByClerkId": "CONFIG/operator-audit: invitedByClerkId identifies the inviting organizer, not the reviewer; retained as invitation provenance.",
  "EulaAcceptance.acceptedByClerkId": "OWNED/retained-link: the acceptance account link remains legal evidence; this catalog selects by acceptedByEmail or the verified acceptedByClerkId and excludes the account id from export.",
  "DataSubjectRequest.requestedByClerkId": "CONFIG/operator-audit: requestedByClerkId records the operator processing a privacy request, not the subject; retained as process evidence.",
  "Invitee.registrationId": "OWNED/retained-link: the invitation retains its claimed registration association after email erasure; the key is not exported.",
  "PushSubscription.registrationId": "OWNED/retained-link: the subscription retains its registration association after credentials and contact data are cleared; the key is not exported.",
  "SupportCase.assigneeClerkId": "CONFIG/operator-audit: assigneeClerkId is the staff case handler, not the requester; retained for shared case routing and excluded from subject export.",
  "MediaRegistration.reviewedBy": "CONFIG/operator-audit: reviewedBy records the staff reviewer, not the media applicant; retained as decision provenance.",
  "MediaRegistration.registrationId": "OWNED/retained-link: the media application retains its issued attendee registration association after contact erasure; the key is not exported.",
  "PartnerOnboardingInvite.clerkInvitationId": "CONFIG/capability-reference: clerkInvitationId identifies an invitation at the identity provider, not a person; excluded from subject export.",
  "PartnerOnboardingInvite.clerkSignInTokenId": "CONFIG/capability-reference: clerkSignInTokenId identifies an identity-provider capability, not a person; excluded from subject export.",
  "PartnerOnboardingInvite.issuedByUserId": "CONFIG/operator-audit: issuedByUserId identifies the operator issuing the partner invite, not its recipient; retained as invitation provenance.",
  "BadgeToken.registrationId": PII_EXEMPTIONS.BadgeToken!,
  "BadgeToken.replacedById": "CONFIG/capability-reference: Self-relation pointing to the successor BadgeToken row in a rotation chain, not a person identifier; excluded from subject erasure and export.",
  "EventSponsorRep.clerkUserId": PII_EXEMPTIONS.EventSponsorRep!,
  "EventSponsorRep.addedByUserId": "CONFIG/operator-audit: addedByUserId records the operator who granted sponsor-rep membership, not a personal profile; retained as administrative provenance.",
  "BadgeScanDisclosure.scannedRegistrationId": PII_EXEMPTIONS.BadgeScanDisclosure!,
  "BadgeScanDisclosure.scannerClerkUserId": PII_EXEMPTIONS.BadgeScanDisclosure!,
  "Lead.capturedByUserId": "CONFIG/operator-audit: capturedByUserId records the sponsor rep who captured the lead as audit context, not the scanned attendee; retained on the company lead and excluded from subject export.",
  "Lead.assignedToUserId": "CONFIG/operator-audit: assignedToUserId records the sponsor rep currently assigned to the company lead, not the scanned attendee; retained for sponsor workflow and excluded from subject export.",
  "Lead.registrationId": "OWNED/retained-link: registrationId links the lead to the scanned registration for de-duplication (SetNull on registration delete); primary erasure clears lead contact fields and excludes the relational key from export.",
};

/** Primary write contract. Layer 3 must derive pending predicates from it and test every field. */
export const PRIMARY_WRITE_FIELDS = {
  Registration: ['firstName', 'lastName', 'email', 'phone', 'emailVerifyTokenHash', 'emailVerifyExpiresAt', 'phoneVerifyCodeHash', 'phoneVerifyExpiresAt', 'transferTokenHash', 'transferTokenExpiresAt'],
  RegistrationAnswer: ['value'],
  ScholarshipApplication: ['firstName', 'lastName', 'email', 'phone', 'organization', 'linkedinUrl', 'xHandle', 'referredBy', 'categoryDetail', 'careerSituation', 'whyAttending'],
  VirtualRegistration: ['firstName', 'lastName', 'email', 'organization'],
  TicketOrder: ['purchaserFirstName', 'purchaserLastName', 'purchaserEmail', 'billingCompany', 'billingContactName', 'billingEmail', 'billingAddress', 'taxId'],
  GroupSeat: ['inviteEmail'],
  CfpSubmission: ['firstName', 'lastName', 'email', 'bio', 'photoUrl', 'organization', 'jobTitle', 'linkedinUrl', 'xHandle', 'youtubeUrl', 'websiteUrl', 'speakerNotes', 'coPresentersJson', 'travelDetails', 'avNeeds', 'shirtSize'],
  SpeakerComm: ['recipientName', 'recipientEmail', 'body', 'subject'],
  VolunteerProfile: ['name', 'email', 'emailNormalized', 'phone', 'interests', 'availability', 'skills', 'otherHelp', 'internalNotes', 'status', 'statusUpdatedAt', 'statusUpdatedById'],
  VolunteerBenefitGrant: ['labelSnapshot', 'conditionsSnapshot'],
} as const satisfies Record<(typeof ERASE_MODELS)[number], readonly string[]>;
