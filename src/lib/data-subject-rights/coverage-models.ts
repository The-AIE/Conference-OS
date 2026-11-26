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
  delegate: string,
  schemaModel: string,
  redact: Readonly<Record<string, RedactOp>>,
  email?: readonly string[],
  id?: IdRef,
  extra?: {
    emailList?: readonly string[];
    actor?: boolean;
    entity?: boolean;
    config?: boolean;
    ownershipJustification?: string;
  },
): CoverageModel {
  const exportJustification = EXPORT_JUSTIFICATION[schemaModel];
  return {
    delegate,
    model: schemaModel,
    ownership: extra?.config ? 'config' : 'owned',
    ...(email ? { email } : {}),
    ...(id ? { id } : {}),
    ...(extra?.emailList ? { emailList: extra.emailList } : {}),
    ...(extra?.actor ? { actor: true } : {}),
    ...(extra?.entity ? { entity: true } : {}),
    ...(extra?.actor || extra?.entity || SHARED_EXPORT_MODELS.has(schemaModel)
      ? { shared: true }
      : {}),
    ...(extra?.ownershipJustification
      ? { ownershipJustification: extra.ownershipJustification }
      : {}),
    redact,
    exportFields: EXPORT_ALLOWLIST[schemaModel] ?? [],
    ...(exportJustification ? { exportJustification } : {}),
  };
}

const person = {
  firstName: 'name',
  lastName: 'name',
  email: 'alias',
  phone: 'null',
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
      purchaserFirstName: 'name',
      purchaserLastName: 'name',
      purchaserEmail: 'alias',
      accessToken: 'token',
    },
    ['purchaserEmail'],
  ),
  model(
    'affiliateOrganization',
    'AffiliateOrganization',
    { contactName: 'name', contactEmail: 'alias', notes: 'text' },
    ['contactEmail'],
  ),
  model(
    'speakerApplicant',
    'SpeakerApplicant',
    {
      emailNorm: 'alias',
      firstName: 'name',
      lastName: 'name',
      organization: 'null',
      jobTitle: 'null',
      linkedinUrl: 'null',
      clerkUserId: 'null',
      notes: 'text',
    },
    ['emailNorm'],
  ),
  model(
    'sponsor',
    'Sponsor',
    {
      contactName: 'name',
      contactEmail: 'alias',
      contactPhone: 'null',
      linkedinUrl: 'null',
      xHandle: 'null',
      clerkUserId: 'null',
    },
    ['contactEmail'],
  ),
  model('supportChat', 'SupportChat', { visitorEmail: 'alias', visitorName: 'name' }, ['visitorEmail']),
  model('newsletterSubscriber', 'NewsletterSubscriber', { email: 'alias' }, ['email']),
  model(
    'broadcastRecipient',
    'BroadcastRecipient',
    { name: 'name', email: 'alias', phone: 'null' },
    ['email'],
  ),
  model(
    'volunteerSignup',
    'VolunteerSignup',
    { name: 'name', email: 'alias', phone: 'null', clerkUserId: 'null', notes: 'text' },
    ['email'],
  ),
  model(
    'sessionSignup',
    'SessionSignup',
    { name: 'name', email: 'alias', clerkUserId: 'null' },
    ['email'],
  ),
  model(
    'sponsorCompTicket',
    'SponsorCompTicket',
    { claimedByEmail: 'alias' },
    ['claimedByEmail'],
  ),
  model(
    'cfpReviewer',
    'CfpReviewer',
    {
      email: 'alias',
      name: 'name',
      clerkUserId: 'null',
      inviteTokenJti: 'null',
      inviteTokenExpiresAt: 'null',
      inviteTokenUsedAt: 'null',
    },
    ['email'],
  ),
  model(
    'vendor',
    'Vendor',
    {
      contactName: 'name',
      contactEmail: 'alias',
      contactPhone: 'null',
      notes: 'text',
    },
    ['contactEmail'],
  ),
  model('eulaAcceptance', 'EulaAcceptance', { acceptedByEmail: 'alias', ipAddress: 'null' }, [
    'acceptedByEmail',
  ]),
  model(
    'bugReport',
    'BugReport',
    {
      reporterEmail: 'alias',
      reporterName: 'name',
      reporterClerkId: 'null',
      description: 'text',
      title: 'text',
      pageUrl: 'null',
      screenshotUrl: 'null',
      pageContext: 'json',
    },
    ['reporterEmail'],
  ),
  model(
    'attendeeConsent',
    'AttendeeConsent',
    {
      attendeeEmail: 'aliasAny',
      clerkUserId: 'null',
      sourceIp: 'null',
    },
    ['attendeeEmail'],
    [['clerkUserId', 'clerk']],
  ),
  model(
    'commPreference',
    'CommPreference',
    { email: 'alias', phone: 'null', clerkUserId: 'null' },
    ['email'],
  ),
  model('invitee', 'Invitee', { email: 'alias', name: 'name' }, ['email']),
  model(
    'crmContact',
    'CrmContact',
    {
      ...person,
      companyName: 'null',
      jobTitle: 'null',
      tags: 'empty',
      roleHints: 'empty',
    },
    ['email'],
  ),
  model(
    'crmContactEnrichment',
    'CrmContactEnrichment',
    {
      companyName: 'null',
      jobTitle: 'null',
      linkedInUrl: 'null',
      companySize: 'null',
      industry: 'null',
      raw: 'json',
    },
    undefined,
    [['contactId', 'contact']],
    {
      ownershipJustification: 'contactId is the subject\'s own CrmContact; the enrichment row is that person\'s provider profile and names no other person.',
    },
  ),
  model(
    'crmContactLink',
    'CrmContactLink',
    {},
    undefined,
    [['contactId', 'contact']],
    {
      ownershipJustification: 'contactId is the subject\'s own CrmContact; the link row is that person\'s role join and names no other person.',
    },
  ),
  model(
    'pushSubscription',
    'PushSubscription',
    { email: 'alias', clerkUserId: 'null', userAgent: 'null', endpoint: 'token', p256dh: 'text', auth: 'text' },
    ['email'],
  ),
  model('eventMember', 'EventMember', { email: 'alias', userId: 'null' }, ['email']),
  model('ceProgramRole', 'CeProgramRole', { email: 'alias', name: 'name', clerkUserId: 'null' }, [
    'email',
  ]),
  model(
    'supportCase',
    'SupportCase',
    {
      fromEmail: 'alias',
      fromName: 'name',
      subject: 'text',
      csatComment: 'text',
    },
    ['fromEmail'],
  ),
  // Own email only. caseId would select every person on the subject's case (#421).
  model(
    'supportCaseParticipant',
    'SupportCaseParticipant',
    { email: 'alias', name: 'name' },
    ['email'],
  ),
  model(
    'mediaRegistration',
    'MediaRegistration',
    {
      firstName: 'name',
      lastName: 'name',
      email: 'alias',
      outlet: 'text',
      roleTitle: 'text',
      portfolioUrl: 'null',
      coverageIntent: 'text',
      datesAttending: 'text',
      reviewNotes: 'text',
      accessToken: 'token',
    },
    ['email'],
  ),
  model(
    'mediaPartnerApplication',
    'MediaPartnerApplication',
    {
      contactName: 'name',
      contactEmail: 'alias',
      description: 'text',
      reviewNotes: 'text',
    },
    ['contactEmail'],
  ),
  model(
    'lead',
    'Lead',
    { firstName: 'name', lastName: 'name', email: 'alias', companyName: 'null', jobTitle: 'null' },
    ['email'],
  ),
  model('orgPartnerContact', 'OrgPartnerContact', { name: 'name', email: 'alias' }, ['email']),
  model(
    'partnerOnboardingInvite',
    'PartnerOnboardingInvite',
    { email: 'alias', clerkUserId: 'null' },
    ['email'],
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
      bio: 'text',
      interests: 'empty',
      photoUrl: 'null',
      xHandle: 'null',
      linkedinUrl: 'null',
      websiteUrl: 'null',
      githubUrl: 'null',
    },
    undefined,
    [['registrationId', 'registration']],
    {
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
      ownershipJustification: 'registrationId is the subject\'s own Registration; the connect token belongs to that person.',
    },
  ),
  model(
    'userProfile',
    'UserProfile',
    {
      city: 'null',
      state: 'null',
      workplace: 'null',
      jobTitle: 'null',
      bio: 'text',
      xHandle: 'null',
      linkedinUrl: 'null',
      githubUrl: 'null',
      youtubeUrl: 'null',
      websiteUrl: 'null',
      avatarUrl: 'null',
    },
    undefined,
    [['clerkUserId', 'clerk']],
  ),
  model(
    'ceParticipantProfile',
    'CeParticipantProfile',
    {
      profession: 'null',
      jurisdiction: 'null',
      licenseIdsJson: 'json',
    },
    undefined,
    [['registrationId', 'registration']],
    {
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
      ownershipJustification: 'registrationId is the subject\'s own Registration; the review is that person\'s event review.',
    },
  ),
  model(
    'domainEvent',
    'DomainEvent',
    { payload: 'json', actorId: 'text' },
    ['actorId'],
    undefined,
    { actor: true },
  ),
  model(
    'auditLog',
    'AuditLog',
    { diff: 'json', ip: 'null', actorId: 'text' },
    ['actorId'],
    undefined,
    { actor: true, entity: true },
  ),
];

/**
 * Rows removed from erase and export. A linked row is reached through another
 * record or holds more than one person. Exemption reasons are in PII_EXEMPTIONS
 * and must contain "linked/multi-person row — #421".
 */
export const REMOVED_LINKED_MODELS = [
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
  'SupportCaseMessage',
  'SupportCaseNote',
  'SupportMessage',
  'UnroutedInboundEmail',
] as const;
