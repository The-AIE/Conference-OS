/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { anonymizeEmail, isAnonymizedEmail } from './alias';
import { emailValueMatches } from './redact';
import {
  REDACTED_NAME, volunteerGrantErasureUpdate,
  registrationErasureUpdate, volunteerProfileErasureUpdate,
} from './subject';

const named = (row: { email: string }) => ({
  firstName: REDACTED_NAME, lastName: REDACTED_NAME,
  email: isAnonymizedEmail(row.email) ? row.email : anonymizeEmail(row.email),
});

/** These exact payloads drive both writes and post-commit pending checks. */
export const PRIMARY_ERASURE_DATA = {
  Registration: (row: { email: string }, subjectEmail = row.email) =>
    registrationErasureUpdate(isAnonymizedEmail(row.email) ? row.email : subjectEmail),
  RegistrationAnswer: () => ({ value: '[redacted]' }),
  ScholarshipApplication: (row: { email: string }, subjectEmail = row.email) => ({
    ...named({ email: isAnonymizedEmail(row.email) ? row.email : subjectEmail }), phone: null, organization: null, linkedinUrl: null, xHandle: null,
    referredBy: null, categoryDetail: null, careerSituation: '[redacted]', whyAttending: '[redacted]',
  }),
  VirtualRegistration: (row: { email: string }) => ({ ...named(row), organization: null }),
  CfpSubmission: (row: { email: string }) => ({
    ...named(row), bio: '[redacted]', photoUrl: null, organization: null, jobTitle: null,
    linkedinUrl: null, xHandle: null, youtubeUrl: null, websiteUrl: null,
    speakerNotes: null, travelDetails: null, avNeeds: null, shirtSize: null,
  }),
  SpeakerComm: (row: { recipientEmail: string; subject: string | null }) => ({
    recipientName: REDACTED_NAME,
    recipientEmail: isAnonymizedEmail(row.recipientEmail) ? row.recipientEmail : anonymizeEmail(row.recipientEmail),
    body: '[redacted]', subject: row.subject ? '[redacted]' : row.subject,
  }),
  TicketOrder: <Company extends string | null>(row: {
    purchaserEmail: string; billingEmail: string; billingCompany: Company;
  }, emails: readonly string[]) => ({
    ...(emailValueMatches(row.purchaserEmail, emails) ? {
      purchaserFirstName: REDACTED_NAME, purchaserLastName: REDACTED_NAME,
      purchaserEmail: isAnonymizedEmail(row.purchaserEmail) ? row.purchaserEmail : anonymizeEmail(row.purchaserEmail),
    } : {}),
    ...(emailValueMatches(row.billingEmail, emails) ? {
      billingCompany: row.billingCompany ? REDACTED_NAME : row.billingCompany,
      billingContactName: REDACTED_NAME,
      billingEmail: isAnonymizedEmail(row.billingEmail) ? row.billingEmail : anonymizeEmail(row.billingEmail),
      billingAddress: '[redacted]', taxId: null,
    } : {}),
  }),
  GroupSeat: (row: { inviteEmail: string | null }, emails: readonly string[]) =>
    row.inviteEmail && emailValueMatches(row.inviteEmail, emails)
      ? { inviteEmail: isAnonymizedEmail(row.inviteEmail) ? row.inviteEmail : anonymizeEmail(row.inviteEmail) } : {},
  VolunteerProfile: (row: { id: string; email: string }, subjectEmail: string) =>
    volunteerProfileErasureUpdate(subjectEmail, row),
  VolunteerBenefitGrant: volunteerGrantErasureUpdate,
};
