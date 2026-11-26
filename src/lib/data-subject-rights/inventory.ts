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
  'A scanned JSON value that contains only a name, with no subject email, phone, or stored id, is not selected. A shared name would erase a different person.',
  'A scanned JSON row that holds only a phone or id learned from a model read after that scan is not selected. The follow-up reloads matches until the id and phone sets stop growing, then writes. A name learned from a CRM contact does not pull a Broadcast scanned earlier back in.',
  'DomainEvent and AuditLog are scanned in id order until a short page. A failed or repeating read aborts the erasure. The scan is not capped into a silent success, and it is unbounded in cost.',
  'Scalar-list email columns are matched with Prisma has against the normalized lookup values. A list entry that differs only by case and is the row\'s only identifier is not selected.',
  'Rows that store only a Clerk id and no email, name, phone, or free-text column (Referral, KarmaLedgerEntry) are not rewritten.',
  'Volunteer waiver acceptance still refuses erasure until manual review. That evidence is not anonymized by this path.',
  'Ledger rows completed before the keyed hash still hold plaintext until the next export or erasure for that same address rewrites them.',
  'DirectoryConnectToken is an opaque capability. Erasure deactivates it and replaces the token. The schema name detector does not see it; the coverage list and its behavior test do.',
  'AttendeeMessage is one shared row. Erasure clears the body when either registration is the subject, so the other participant loses that message text.',
  'GroupSeat.claimToken is a required unique capability. Erasure anonymizes inviteEmail and leaves the token, because one updateMany cannot assign a different token per seat and a per-seat write would grow with the seat count. An already-issued claim link still resolves until the seat is revoked.',
  'JSON scans replace a phone number only when the harvested phone is at least 5 characters. Phone columns are still cleared.',
] as const;

export const PII_EXEMPTIONS: Readonly<Record<string, string>> = {
  EventTestimonial:
    'Public author name and quote with no email, Clerk id, or registration id. A shared display name would redact the wrong person, so this row is exempt until the model has a subject key.',
};
