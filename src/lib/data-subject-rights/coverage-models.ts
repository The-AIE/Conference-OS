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

/** CRM notes, tasks, and activity. Kind stays in the predicate so ids from different tables cannot collide. */
const CRM_SUBJECT = [
  ['subjectId', 'registration', 'subjectKind', 'REGISTRATION'],
  ['subjectId', 'volunteer', 'subjectKind', 'VOLUNTEER'],
  ['subjectId', 'cfp', 'subjectKind', 'SPEAKER'],
  ['subjectId', 'contact', 'subjectKind', 'PARTNER'],
] as const satisfies IdRef;

function model(
  delegate: string,
  schemaModel: string,
  redact: Readonly<Record<string, RedactOp>>,
  email?: readonly string[],
  id?: IdRef,
  extra?: { emailList?: readonly string[]; scan?: boolean },
): CoverageModel {
  const exportJustification = EXPORT_JUSTIFICATION[schemaModel];
  return {
    delegate,
    model: schemaModel,
    ...(email ? { email } : {}),
    ...(id ? { id } : {}),
    ...(extra?.emailList ? { emailList: extra.emailList } : {}),
    ...(extra?.scan ? { scan: true } : {}),
    ...(extra?.scan || SHARED_EXPORT_MODELS.has(schemaModel) ? { shared: true } : {}),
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
  model('event', 'Event', { supportEmail: 'alias' }, ['supportEmail']),
  model('organization', 'Organization', { contactEmail: 'alias' }, ['contactEmail']),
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
  model(
    'promoterReport',
    'PromoterReport',
    { promoterName: 'name', promoterEmail: 'alias', reportData: 'json' },
    ['promoterEmail'],
  ),
  model('supportChat', 'SupportChat', { visitorEmail: 'alias', visitorName: 'name' }, ['visitorEmail']),
  model(
    'supportMessage',
    'SupportMessage',
    { content: 'text' },
    undefined,
    [['chatId', 'chat']],
  ),
  model('newsletterSubscriber', 'NewsletterSubscriber', { email: 'alias' }, ['email']),
  model(
    'broadcastRecipient',
    'BroadcastRecipient',
    { name: 'name', email: 'alias', phone: 'null' },
    ['email'],
    [['registrationId', 'registration']],
  ),
  model('broadcast', 'Broadcast', { audience: 'json', body: 'json', smsBody: 'json' }, undefined, undefined, {
    scan: true,
  }),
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
    [['registrationId', 'registration']],
  ),
  model(
    'sponsorCompTicket',
    'SponsorCompTicket',
    { claimedByEmail: 'alias' },
    ['claimedByEmail'],
    [['claimedByRegistrationId', 'registration']],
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
  ),
  model(
    'crmContactLink',
    'CrmContactLink',
    {},
    undefined,
    [['contactId', 'contact']],
  ),
  model(
    'crmContactCollision',
    'CrmContactCollision',
    {
      incomingEmail: 'alias',
      incomingFirstName: 'name',
      incomingLastName: 'name',
      incomingPhone: 'null',
      incomingCompanyName: 'null',
      incomingJobTitle: 'null',
      incomingTags: 'empty',
      incomingRoleHints: 'empty',
      existingFirstName: 'name',
      existingLastName: 'name',
    },
    ['incomingEmail'],
    [['contactId', 'contact']],
  ),
  model('crmNote', 'CrmNote', { body: 'text' }, undefined, CRM_SUBJECT),
  model('crmTask', 'CrmTask', { title: 'text' }, undefined, CRM_SUBJECT),
  model(
    'crmActivity',
    'CrmActivity',
    { summary: 'text', payload: 'json' },
    undefined,
    CRM_SUBJECT,
  ),
  model(
    'pushSubscription',
    'PushSubscription',
    { email: 'alias', clerkUserId: 'null', userAgent: 'null', endpoint: 'token', p256dh: 'text', auth: 'text' },
    ['email'],
    [['registrationId', 'registration']],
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
  // Author email only. caseId or toEmails would select a message someone else wrote (#421).
  model(
    'supportCaseMessage',
    'SupportCaseMessage',
    {
      fromEmail: 'alias',
      toEmails: 'emails',
      subject: 'text',
      bodyText: 'text',
      bodyHtmlSanitized: 'text',
      attachmentsJson: 'json',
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
  // Author clerk id only. caseId would select every note on the subject's case (#421).
  model(
    'supportCaseNote',
    'SupportCaseNote',
    { bodyMarkdown: 'text' },
    undefined,
    [['authorClerkId', 'clerk']],
  ),
  // Shared inbound. Alias only the subject's mailbox. The subject line and
  // raw payload stay, so the other party does not lose that content.
  model(
    'unroutedInboundEmail',
    'UnroutedInboundEmail',
    { fromEmail: 'alias', toEmail: 'alias' },
    ['fromEmail', 'toEmail'],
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
    [['registrationId', 'registration']],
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
  ),
  model(
    'cfpSubmissionNote',
    'CfpSubmissionNote',
    { authorName: 'name', body: 'text' },
    undefined,
    [['submissionId', 'cfp']],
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
  ),
  model(
    'directoryConnectToken',
    'DirectoryConnectToken',
    { token: 'token', active: 'off' },
    undefined,
    [['registrationId', 'registration']],
  ),
  // One shared row. Erasure does not clear the body. Both registration ids
  // select the row. Those ids are required foreign keys and are not rewritten.
  model(
    'attendeeMessage',
    'AttendeeMessage',
    {},
    undefined,
    [
      ['fromRegistrationId', 'registration'],
      ['toRegistrationId', 'registration'],
    ],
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
  ),
  model(
    'termsAcceptance',
    'TermsAcceptance',
    { ip: 'null', userAgent: 'null' },
    undefined,
    [['registrationId', 'registration']],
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
  ),
  model(
    'domainEvent',
    'DomainEvent',
    { payload: 'json', actorId: 'text' },
    undefined,
    undefined,
    { scan: true },
  ),
  model(
    'auditLog',
    'AuditLog',
    { diff: 'json', ip: 'null', actorId: 'text' },
    undefined,
    undefined,
    { scan: true },
  ),
];
