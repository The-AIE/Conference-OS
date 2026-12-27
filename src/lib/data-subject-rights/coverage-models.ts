/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  EXPORT_ALLOWLIST,
  EXPORT_JUSTIFICATION,
  SHARED_EXPORT_MODELS,
  type AnchorName,
  type CoverageModel,
  type RedactOp,
} from './inventory';

export type { CoverageModel };

type IdRef = ReadonlyArray<readonly [string, AnchorName, string?, string?]>;

function model(
  delegate: string, schemaModel: string, redact: Readonly<Record<string, RedactOp>>,
  email?: readonly string[],
  id?: IdRef,
  extra?: {
    emailList?: readonly string[];
    phone?: readonly string[];
    actor?: boolean;
    config?: boolean;
    ownershipJustification?: string;
    ownedVia?: readonly string[];
    ownedColumns?: readonly string[];
    mailboxPartitions?: CoverageModel['mailboxPartitions'];
  },
): CoverageModel {
  const exportJustification = EXPORT_JUSTIFICATION[schemaModel];
  return {
    delegate,
    model: schemaModel, ownership: extra?.config ? 'config' : 'owned',
    ...(email ? { email } : {}),
    ...(extra?.mailboxPartitions ? { mailboxPartitions: extra.mailboxPartitions } : {}),
    ...(id ? { id } : {}),
    ...(extra?.phone ? { phone: extra.phone } : {}),
    ...(extra?.emailList ? { emailList: extra.emailList } : {}),
    ...(extra?.actor ? { actor: true } : {}),
    ...(extra?.actor || SHARED_EXPORT_MODELS.has(schemaModel)
      ? { shared: true }
      : {}),
    ...(extra?.ownershipJustification
      ? { ownershipJustification: extra.ownershipJustification }
      : {}),
    ...(extra?.ownedVia ? { ownedVia: extra.ownedVia } : {}),
    redact,
    ...(extra?.ownedColumns ? { ownedColumns: extra.ownedColumns } : {}),
    exportFields: EXPORT_ALLOWLIST[schemaModel] ?? [],
    ...(exportJustification ? { exportJustification } : {}),
  };
}

const person = {
  firstName: 'name', lastName: 'name', email: 'alias', phone: 'null',
} as const;

export const COVERAGE_MODELS: readonly CoverageModel[] = [
  model('event', 'Event', { supportEmail: 'alias' }, ['supportEmail'], undefined, { config: true }),
  model(
    'organization',
    'Organization',
    { contactEmail: 'alias' },
    ['contactEmail'],
    undefined,
    { config: true },
  ),
  model(
    'groupOrder',
    'GroupOrder',
    {
      purchaserFirstName: 'name', purchaserLastName: 'name', purchaserEmail: 'alias', accessToken: 'token',
    },
    ['purchaserEmail'],
  ),
  model(
    'speakerApplicant',
    'SpeakerApplicant',
    {
      emailNorm: 'aliasRow', firstName: 'name', lastName: 'name', organization: 'null', jobTitle: 'null', linkedinUrl: 'null', clerkUserId: 'null', notes: 'text',
    },
    ['emailNorm'],
    [['clerkUserId', 'clerk']],
  ),
  model('supportChat', 'SupportChat', { visitorEmail: 'alias', visitorName: 'name' }, ['visitorEmail']),
  model('newsletterSubscriber', 'NewsletterSubscriber', { email: 'aliasRow' }, ['email']),
  model(
    'broadcastRecipient',
    'BroadcastRecipient',
    { name: 'name', email: 'aliasRow', phone: 'null' },
    ['email'],
    [['registrationId', 'registration']],
    { phone: ['phone'], ownedVia: ['registrationId'], ownershipJustification: 'registrationId names the subject\'s owned registration; the recipient is owned only when its copied email matches the pre-erasure registration email.' },
  ),
  model(
    'volunteerSignup',
    'VolunteerSignup',
    { name: 'name', email: 'aliasRow', phone: 'null', clerkUserId: 'null', notes: 'text' },
    ['email'],
    [['clerkUserId', 'clerk']],
    { phone: ['phone'] },
  ),
  model(
    'sessionSignup',
    'SessionSignup',
    { name: 'name', email: 'aliasAny', clerkUserId: 'null' },
    ['email'],
    [['clerkUserId', 'clerk'], ['registrationId', 'registration']],
    { ownedVia: ['registrationId'], ownershipJustification: 'registrationId names the subject\'s owned registration and the signup email must match its pre-erasure email.' },
  ),
  model(
    'sponsorCompTicket',
    'SponsorCompTicket',
    { claimedByEmail: 'alias', assigneeName: 'null', assigneeEmail: 'null', lastSentAt: 'null' },
    ['claimedByEmail', 'assigneeEmail'],
    undefined,
    {
      mailboxPartitions: [
        { email: 'claimedByEmail', fields: ['claimedByEmail'] },
        { email: 'assigneeEmail', fields: ['assigneeEmail', 'assigneeName', 'lastSentAt'] },
      ],
    },
  ),
  model(
    'cfpReviewer',
    'CfpReviewer',
    {
      email: 'aliasRow', name: 'name', clerkUserId: 'null', inviteTokenJti: 'null', inviteTokenExpiresAt: 'null', inviteTokenUsedAt: 'null',
    },
    ['email'],
    [['clerkUserId', 'clerk']],
  ),
  model('eulaAcceptance', 'EulaAcceptance', { acceptedByEmail: 'aliasAny', ipAddress: 'null' }, [
    'acceptedByEmail',
  ], [['acceptedByClerkId', 'clerk']]),
  model(
    'bugReport',
    'BugReport',
    {
      reporterEmail: 'aliasRow', reporterName: 'name', reporterClerkId: 'null', pageUrl: 'null', screenshotUrl: 'null', pageContext: 'json',
    },
    ['reporterEmail'],
    [['reporterClerkId', 'clerk']],
  ),
  model(
    'attendeeConsent',
    'AttendeeConsent',
    {
      attendeeEmail: 'aliasAny', clerkUserId: 'null', sourceIp: 'null',
    },
    ['attendeeEmail'],
    [['clerkUserId', 'clerk']],
  ),
  model(
    'commPreference',
    'CommPreference',
    { email: 'aliasRow', phone: 'null', clerkUserId: 'null' },
    ['email'],
    [['clerkUserId', 'clerk']],
    { phone: ['phone'] },
  ),
  model('invitee', 'Invitee', { email: 'aliasRow', name: 'name' }, ['email']),
  model(
    'crmContact',
    'CrmContact',
    {
      ...person, email: 'aliasRow',
      companyName: 'null', jobTitle: 'null', tags: 'empty', roleHints: 'empty',
    },
    ['email'],
    undefined,
    { phone: ['phone'] },
  ),
  model(
    'crmContactEnrichment',
    'CrmContactEnrichment',
    {
      companyName: 'null', jobTitle: 'null', linkedInUrl: 'null', companySize: 'null', industry: 'null', raw: 'json',
    },
    undefined,
    [['contactId', 'contact']],
    {
      ownedVia: ['contactId'],
      ownershipJustification: 'contactId comes only from a CrmContact matched by the subject\'s requested email or an owned registration with the same copied email, never by phone alone; the enrichment row is that person\'s provider profile and names no other person.',
    },
  ),
  model(
    'crmContactLink',
    'CrmContactLink',
    {},
    undefined,
    [['contactId', 'contact']],
    {
      ownedVia: ['contactId'],
      ownershipJustification: 'contactId comes only from a CrmContact matched by the subject\'s requested email or an owned registration with the same copied email, never by phone alone; the link row is that person\'s role join and names no other person.',
    },
  ),
  model(
    'pushSubscription',
    'PushSubscription',
    { email: 'aliasRow', clerkUserId: 'null', userAgent: 'null', endpoint: 'token', p256dh: 'text', auth: 'text' },
    ['email'],
    [['clerkUserId', 'clerk']],
  ),
  model(
    'eventMember', 'EventMember', { email: 'aliasRow', userId: 'null' },
    ['email'], [['userId', 'clerk']],
  ),
  model(
    'ceProgramRole', 'CeProgramRole', { email: 'aliasRow', name: 'name', clerkUserId: 'null' },
    ['email'], [['clerkUserId', 'clerk']],
  ),
  model(
    'supportCase',
    'SupportCase',
    {
      fromEmail: 'alias', fromName: 'name', csatComment: 'text', csatToken: 'token',
    },
    ['fromEmail'],
  ),
  // Own email only. caseId would select every person on the subject's case (#421).
  model(
    'supportCaseParticipant',
    'SupportCaseParticipant',
    { email: 'aliasRow', name: 'name' },
    ['email'],
  ),
  model(
    'mediaRegistration',
    'MediaRegistration',
    {
      firstName: 'name', lastName: 'name', email: 'aliasAny', outlet: 'text', roleTitle: 'text', portfolioUrl: 'null', coverageIntent: 'text', datesAttending: 'text', reviewNotes: 'text',
      accessToken: 'token',
    },
    ['email'],
    [['registrationId', 'registration']],
    { ownedVia: ['registrationId'], ownershipJustification: 'registrationId names the subject\'s owned registration and the media email must match its pre-erasure email.' },
  ),
  model(
    'lead',
    'Lead',
    { firstName: 'name', lastName: 'name', email: 'alias', companyName: 'null', jobTitle: 'null' },
    ['email'],
  ),
  model(
    'communityPartnerOrganizer', 'CommunityPartnerOrganizer',
    { name: 'name', email: 'aliasRow', inviteId: 'null', deliveryState: 'null', deliveryClaimedAt: 'null' },
    ['email'],
  ),
  model('orgPartnerContact', 'OrgPartnerContact', { name: 'name', email: 'alias' }, ['email']),
  model(
    'partnerOnboardingInvite',
    'PartnerOnboardingInvite',
    { email: 'aliasRow', clerkUserId: 'null' },
    ['email'],
    [['clerkUserId', 'clerk']],
  ),
  model(
    'queueRoutingRule',
    'QueueRoutingRule',
    { matchValue: 'alias' },
    ['matchValue'],
    undefined,
    { config: true },
  ),
  model(
    'directoryProfile',
    'DirectoryProfile',
    {
      bio: 'text', interests: 'empty', photoUrl: 'null', xHandle: 'null', linkedinUrl: 'null', websiteUrl: 'null', githubUrl: 'null',
    },
    undefined,
    [['registrationId', 'registration']],
    {
      ownedVia: ['registrationId'],
      ownershipJustification: 'registrationId is the subject\'s own Registration; DirectoryProfile is that person\'s directory row.',
    },
  ),
  model(
    'directoryConnectToken',
    'DirectoryConnectToken',
    { token: 'token', active: 'off' },
    undefined,
    [['registrationId', 'registration']],
    {
      ownedVia: ['registrationId'],
      ownershipJustification: 'registrationId is the subject\'s own Registration; the connect token belongs to that person.',
    },
  ),
  model(
    'userProfile',
    'UserProfile',
    {
      city: 'null', state: 'null', workplace: 'null', jobTitle: 'null', bio: 'text', xHandle: 'null', linkedinUrl: 'null', githubUrl: 'null', youtubeUrl: 'null', websiteUrl: 'null', avatarUrl: 'null',
    },
    undefined,
    [['clerkUserId', 'clerk']],
  ),
  model(
    'ceParticipantProfile',
    'CeParticipantProfile',
    {
      profession: 'null', jurisdiction: 'null', licenseIdsJson: 'json',
    },
    undefined,
    [['registrationId', 'registration']],
    {
      ownedVia: ['registrationId'],
      ownershipJustification: 'registrationId is the subject\'s own Registration; this profile is that person\'s CE record.',
    },
  ),
  model(
    'termsAcceptance',
    'TermsAcceptance',
    { ip: 'null', userAgent: 'null' },
    undefined,
    [['registrationId', 'registration']],
    {
      ownedVia: ['registrationId'],
      ownershipJustification: 'registrationId is the subject\'s own Registration; the acceptance is that person\'s terms record.',
    },
  ),
  model(
    'sessionReview',
    'SessionReview',
    { comment: 'text', attendeeName: 'name', clerkUserId: 'null' },
    undefined,
    [
      ['registrationId', 'registration'],
      ['clerkUserId', 'clerk'],
    ],
    {
      ownedVia: ['registrationId'],
      ownershipJustification: 'registrationId is the subject\'s own Registration; the review is that person\'s session review.',
    },
  ),
  model(
    'eventReview',
    'EventReview',
    { comment: 'text', attendeeName: 'name', clerkUserId: 'null' },
    undefined,
    [
      ['registrationId', 'registration'],
      ['clerkUserId', 'clerk'],
    ],
    {
      ownedVia: ['registrationId'],
      ownershipJustification: 'registrationId is the subject\'s own Registration; the review is that person\'s event review.',
    },
  ),
  model('directoryConnection', 'DirectoryConnection', {}, undefined, [['fromRegistrationId', 'registration']], {
    ownedColumns: ['fromRegistrationId', 'source', 'createdAt'],
    ownedVia: ['fromRegistrationId'],
    ownershipJustification: "fromRegistrationId is the subject's own Registration; only their outgoing connection metadata is exported, excluding the other person's identity and incoming edges. The shared edge is retained on erasure.",
  }),
  model('messageBlock', 'MessageBlock', {}, undefined, [['blockerRegistrationId', 'registration']], {
    ownedColumns: ['blockerRegistrationId', 'createdAt'],
    ownedVia: ['blockerRegistrationId'],
    ownershipJustification: "blockerRegistrationId is the subject's own Registration; only their block creation time is exported, excluding the blocked person and incoming blocks. Erasure preserves the safety preference.",
  }),
  // The shared program row is LINKED; this policy owns only its primary-speaker profile.
  model('session', 'Session', {
    speakerName: 'null', speakerTitle: 'null', speakerCompany: 'null', speakerBio: 'null',
    speakerPhoto: 'null', speakerXHandle: 'null', speakerLinkedin: 'null', speakerClerkUserId: 'null',
  }, undefined, [['speakerClerkUserId', 'clerk']], {
    ownedColumns: ['speakerName', 'speakerTitle', 'speakerCompany', 'speakerBio', 'speakerPhoto', 'speakerXHandle', 'speakerLinkedin', 'speakerClerkUserId'],
    ownershipJustification: "speakerClerkUserId is the subject's verified Clerk id; ownership covers only the embedded primary-speaker profile, never shared session content or organizer-authored speakerBlurb.",
  }),
  model('sessionSpeaker', 'SessionSpeaker', { name: 'name', title: 'null', company: 'null', imageUrl: 'null', linkedinUrl: 'null', bio: 'null', clerkUserId: 'null' }, undefined, [['clerkUserId', 'clerk']]),
  model('userBadge', 'UserBadge', { clerkUserId: 'token' }, undefined, [['clerkUserId', 'clerk']]),
  model('karmaLedgerEntry', 'KarmaLedgerEntry', { clerkUserId: 'token', metadata: 'json' }, undefined, [['clerkUserId', 'clerk']]),
  model('mcpOAuthAuthorizationCode', 'McpOAuthAuthorizationCode', { clerkUserId: 'token', codeHash: 'token', codeChallenge: 'token' }, undefined, [['clerkUserId', 'clerk']]),
  model(
    'domainEvent',
    'DomainEvent',
    { payload: 'json', actorId: 'text' },
    undefined,
    undefined,
    { actor: true },
  ),
  model(
    'auditLog',
    'AuditLog',
    { diff: 'json', ip: 'null', actorId: 'text' },
    undefined,
    undefined,
    // Actor only. actorId is an id, matched exactly. An entityId is not a selector (#421).
    { actor: true },
  ),
];

/**
 * Whole rows excluded from erase and export; explicit ownedColumns policies may
 * cover a subject-only subset. A linked row holds more than one person. Exemption reasons are in PII_EXEMPTIONS
 * and must contain "linked/multi-person row — #421".
 */
export const REMOVED_LINKED_MODELS = [
  'PageView', 'Post', 'SessionPullQuote', 'DirectoryConnection', 'MessageBlock',
  'EventSponsor', 'AffiliateOrganization', 'Vendor', 'MediaPartnerApplication', 'Session', 'VolunteerWaiverAcceptance', 'MessageReport', 'SessionAttendanceEvidence', 'AttendanceException', 'SupportCaseViewer', 'CrmDeliverable', 'Project', 'ProjectMilestone', 'ProjectTask', 'ProjectTaskNote', 'ProjectTaskAttachment', 'EventPlan', 'EventPlanFigure', 'EventPlanDocument', 'BoothStaffToken',
  'CommunityPartnerApplication',
  'PartnerPage',
  'CrmDeliverableRevision',
  'AttendeeMessage',
  'Broadcast',
  'CfpReviewRecusal',
  'CfpScore',
  'CfpSubmissionNote',
  'CrmActivity',
  'CrmContactCollision',
  'CrmNote',
  'CrmTask',
  'PromoterReport',
  'Referral',
  'Sponsor',
  'SupportCaseMessage',
  'SupportCaseNote',
  'SupportMessage',
  'UnroutedInboundEmail', 'BadgeScanDisclosure', 'EventSponsorRep',
] as const;

/** Company rows may contain multiple contacts; never infer personal ownership. */
export const ORGANIZATION_RECORD_MODELS: ReadonlySet<string> = new Set([
  'Organization', 'Sponsor', 'EventSponsor', 'AffiliateOrganization', 'Vendor',
  'MediaPartnerApplication', 'CommunityPartnerApplication', 'EventAttendeeOrganization',
  'PartnerPage',
  'CrmDeliverableRevision',
]);
