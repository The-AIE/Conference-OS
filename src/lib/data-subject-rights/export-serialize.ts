/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { EXPORT_POLICIES } from './export-fields';
import { EXPORT_PROJECTION_KNOWN_LIMITS } from './export-projection';
import { PII_EXEMPTIONS, PERSON_REFERENCE_EXEMPTIONS } from './inventory';
import { COVERAGE_MODELS } from './coverage-models';
import type { ExportCollection } from './export-read';
import type { DataSubjectExportBundle } from './export';

export const EXPORT_ARTIFACT_KNOWN_LIMITS = [
  'JSON contains the complete projected model sections; CSV contains registrations only. CSV prefixes an apostrophe before cells starting with =, +, -, @, their full-width variants, tab, carriage return or line feed, or spaces, tabs, carriage returns or line feeds followed by a formula initiator; this does not alter JSON values. Registration answers are in models.RegistrationAnswer. Row ids such as row-1 are export-local handles scoped to each model, not database ids. The compatibility subjectClerkUserIds array and CSV account/event columns are empty. VolunteerWaiverAcceptance signed contents are excluded; the compatibility array is empty.',
  'Subject-authored fields may contain third-party details supplied by the subject, including name-only mentions tracked in #421. Phone-only rows are excluded before dependent discovery, even when a caller supplies verified phones. Pre-transfer children (including equal timestamps) and unverifiable parent histories restrict authored content. Transfer timestamps use the app clock and creation timestamps use the database clock; an explicit post-transfer marker is pending #498.',
  'Export leaves source rows and historical requests unchanged. New keyed request and audit rows record processing and completion; an unavailable failure write leaves processing for watchdog retirement. Export failure returns no artifact.',
  'The export describes one RepeatableRead snapshot with a 60-second transaction timeout. Later writes require another export. Discovery and hydration reuse the catalog readers; the 5,000-row limit is checked during discovery and before hydration. Old application workers must be drained before relying on this contract.',
  'The Clerk account and third-party processor copies are outside this database export. Only the requested email and its provider-verified account can identify the subject in this export; phone-only rows are not included in an export requested by email. Names, undisclosed alternate contacts, case membership and staff provenance do not expand discovery. SessionSpeaker without verified account linkage is not selected by name.',
  'Email lookups assume canonical storage; padded email and database Unicode collation can limit discovery. Email-list selectors use exact normalized has matching. Unicode-only receipt lookup scans only allowlisted process receipts; ordinary logs require an exact subject actor. Keyed-only historical receipts are not newly scanned. Phone values do not establish export ownership or authorize dependent enrichment or links. Export preserves discovered row counts, JSON array lengths and verbatim JSON object structure; non-verbatim JSON objects are re-expressed as { entries: [{ key, value }] } with projected keys and values, and erased values cannot be recovered.',
] as const;

export function registrationsToCsv(registrations: Record<string, unknown>[]): string {
  const header = [
    'registrationId',
    'eventSlug',
    'eventName',
    'firstName',
    'lastName',
    'email',
    'phone',
    'organization',
    'jobTitle',
    'status',
    'clerkUserId',
    'createdAt',
  ];
  const escape = (value: string | null | undefined) => {
    const raw = value ?? '';
    // Prefix formula-triggering leading characters so Excel/Sheets treat the
    // cell as literal text. Quote-escaping still runs on the prefixed value.
    const s = /^(?:[=+\-@\t\r\n＝＋－＠]|[ \t\r\n]+[=+\-@＝＋－＠])/.test(raw) ? `'${raw}` : raw;
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [header.join(',')];
  for (const r of registrations) {
    lines.push(
      [
        r.id,
        '',
        '',
        r.firstName,
        r.lastName,
        r.email,
        r.phone,
        r.organization,
        r.jobTitle,
        r.status,
        '',
        r.createdAt,
      ]
        .map((v) => escape(v == null ? '' : String(v)))
        .join(',')
    );
  }
  return lines.join('\n');
}

export function serializeSubjectExport(subjectEmail: string, collection: ExportCollection) {
  const { models, rowCount } = collection;
  if (Object.keys(models).sort().join() !== EXPORT_POLICIES.map(policy => policy.model).sort().join() ||
      Object.values(models).some(rows => !Array.isArray(rows)) ||
      Object.values(models).reduce((sum, rows) => sum + rows.length, 0) !== rowCount) throw new Error('EXPORT_FAILED');
  const bundle: DataSubjectExportBundle = {
    exportedAt: new Date().toISOString(), subjectEmail, subjectClerkUserIds: [], formatVersion: 2, models,
    knownLimits: {
      notes: [...EXPORT_PROJECTION_KNOWN_LIMITS, ...EXPORT_ARTIFACT_KNOWN_LIMITS],
      exclusions: Object.fromEntries([
        ...Object.entries(PII_EXEMPTIONS).map(([model, reason]) => [model, { reason, exportedFields: EXPORT_POLICIES.find(policy => policy.model === model)?.exportFields ?? [] }]),
        ...COVERAGE_MODELS.filter(policy => policy.ownership === 'config').map(policy => [policy.model, { reason: 'CONFIG: shared configuration is excluded from subject export.', exportedFields: [] }]),
      ]),
      retainedReferenceColumns: PERSON_REFERENCE_EXEMPTIONS,
    },
    registrations: models.Registration, scholarshipApplications: models.ScholarshipApplication,
    virtualRegistrations: models.VirtualRegistration, ticketOrders: models.TicketOrder,
    groupSeats: models.GroupSeat, cfpSubmissions: models.CfpSubmission, speakerComms: models.SpeakerComm,
    volunteerProfiles: models.VolunteerProfile, volunteerBenefitGrants: models.VolunteerBenefitGrant,
    volunteerWaiverAcceptances: [],
  };
  return { bundle, json: JSON.stringify(bundle, null, 2), csv: registrationsToCsv(models.Registration) };
}
