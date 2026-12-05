/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  consentedAttendeesToCsv,
  currentSponsorConsentStatus,
  discloseConsenteeAttendees,
  filterAttendeesByActiveConsent,
  isActiveSponsorConsent,
  loadActiveConsentEmailSet,
  normalizeConsentEmail,
  pickLatestConsentRow,
  recordSponsorDataSharingConsent,
  SPONSOR_CONSENT_FIELDS,
  SPONSOR_CONSENT_VERSION,
  SPONSOR_DATA_SHARING_PURPOSE,
  withdrawSponsorDataSharingConsent,
  type AttendeeConsentRow,
  type SponsorConsentDb,
  currentBadgeScanSharing,
  buildBadgeScanDisclosureText,
} from '../../src/lib/sponsor-consent';

function makeConsent(
  overrides: Partial<AttendeeConsentRow> = {}
): AttendeeConsentRow {
  const now = new Date('2026-07-01T12:00:00.000Z');
  return {
    id: 'consent_1',
    eventId: 'evt_1',
    clerkUserId: 'user_1',
    attendeeEmail: 'ada@example.com',
    purpose: SPONSOR_DATA_SHARING_PURPOSE,
    consentText: buildSponsorConsentText('Example Conf'),
    consentVersion: SPONSOR_CONSENT_VERSION,
    granted: true,
    scope: buildDefaultSponsorConsentScope(),
    sourceIp: '203.0.113.10',
    grantedAt: now,
    withdrawnAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeDb(seed: {
  consents?: AttendeeConsentRow[];
  registrations?: Array<{
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    organization: string | null;
    jobTitle: string | null;
  }>;
}) {
  let consents = [...(seed.consents ?? [])];
  const registrations = seed.registrations ?? [];
  const audits: Array<Record<string, unknown>> = [];

  const db = {
    attendeeConsent: {
      create: vi.fn(
        async ({ data }: { data: Record<string, unknown> }) => {
          const now = new Date();
          const row = makeConsent({
            id: `consent_${consents.length + 1}`,
            eventId: (data.eventId as string) ?? null,
            clerkUserId: (data.clerkUserId as string) ?? null,
            attendeeEmail: data.attendeeEmail as string,
            purpose: data.purpose as string,
            consentText: data.consentText as string,
            consentVersion: (data.consentVersion as string) ?? null,
            granted: data.granted as boolean,
            scope: (data.scope as AttendeeConsentRow['scope']) ?? null,
            sourceIp: (data.sourceIp as string) ?? null,
            grantedAt: now,
            withdrawnAt: null,
            createdAt: now,
            updatedAt: now,
          });
          consents.push(row);
          return row;
        }
      ),
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        return consents.filter((c) => {
          if (where?.eventId && c.eventId !== where.eventId) return false;
          if (where?.purpose && c.purpose !== where.purpose) return false;
          if (where?.granted === true && !c.granted) return false;
          if (where?.withdrawnAt === null && c.withdrawnAt != null) return false;
          if (where?.id && typeof where.id === 'object') {
            const ids = (where.id as { in: string[] }).in;
            if (!ids.includes(c.id)) return false;
          } else if (typeof where?.id === 'string' && c.id !== where.id) {
            return false;
          }
          if (where?.OR && Array.isArray(where.OR)) {
            const ok = where.OR.some((clause: Record<string, unknown>) => {
              if (clause.attendeeEmail && c.attendeeEmail === clause.attendeeEmail)
                return true;
              if (clause.clerkUserId && c.clerkUserId === clause.clerkUserId)
                return true;
              return false;
            });
            if (!ok) return false;
          }
          return true;
        });
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id?: { in: string[] } };
          data: { withdrawnAt: Date };
        }) => {
          const ids = where.id?.in ?? [];
          let count = 0;
          consents = consents.map((c) => {
            if (ids.includes(c.id)) {
              count += 1;
              return { ...c, withdrawnAt: data.withdrawnAt };
            }
            return c;
          });
          return { count };
        }
      ),
    },
    registration: {
      findMany: vi.fn(async () => registrations),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `audit_${audits.length + 1}`, ...data };
        audits.push(row);
        return row;
      }),
    },
    eventSponsor: {},
    sponsorTier: {},
    _consents: () => consents,
    _audits: () => audits,
  };

  return db as unknown as SponsorConsentDb & {
    _consents: () => AttendeeConsentRow[];
    _audits: () => Array<Record<string, unknown>>;
  };
}

describe('sponsor consent pure helpers', () => {
  it('normalizes email', () => {
    expect(normalizeConsentEmail('  Ada@Example.COM ')).toBe('ada@example.com');
  });

  it('builds stable disclosure text including event name', () => {
    const text = buildSponsorConsentText('Example Conf 2026');
    expect(text).toContain('Example Conf 2026');
    expect(text).toContain('optional');
    expect(text).toContain('sponsors');
    expect(text).toContain('withdraw');
  });

  it('default scope includes fields + version', () => {
    const scope = buildDefaultSponsorConsentScope();
    expect(scope.purpose).toBe(SPONSOR_DATA_SHARING_PURPOSE);
    expect(scope.fields).toEqual([...SPONSOR_CONSENT_FIELDS]);
    expect(scope.consentVersion).toBe(SPONSOR_CONSENT_VERSION);
    expect(scope.recipients).toBe('event_sponsors');
  });

  it('isActiveSponsorConsent requires granted and not withdrawn', () => {
    expect(isActiveSponsorConsent(makeConsent())).toBe(true);
    expect(
      isActiveSponsorConsent(makeConsent({ granted: false }))
    ).toBe(false);
    expect(
      isActiveSponsorConsent(
        makeConsent({ withdrawnAt: new Date('2026-07-02') })
      )
    ).toBe(false);
    expect(
      isActiveSponsorConsent(
        makeConsent({ purpose: 'marketing' })
      )
    ).toBe(false);
  });

  it('pickLatestConsentRow prefers later grantedAt', () => {
    const older = makeConsent({
      id: 'a',
      grantedAt: new Date('2026-01-01'),
      createdAt: new Date('2026-01-01'),
    });
    const newer = makeConsent({
      id: 'b',
      grantedAt: new Date('2026-06-01'),
      createdAt: new Date('2026-06-01'),
    });
    expect(pickLatestConsentRow([older, newer])?.id).toBe('b');
  });

  it('currentSponsorConsentStatus never backfills history as granted', () => {
    expect(currentSponsorConsentStatus([]).status).toBe('none');
    expect(
      currentSponsorConsentStatus([makeConsent({ granted: false })]).status
    ).toBe('refused');
    expect(
      currentSponsorConsentStatus([
        makeConsent({
          granted: true,
          withdrawnAt: new Date('2026-07-03'),
        }),
      ]).status
    ).toBe('withdrawn');
    expect(currentSponsorConsentStatus([makeConsent()]).active).toBe(true);
  });

  it('filterAttendeesByActiveConsent excludes non-consented', () => {
    const active = new Set(['ada@example.com']);
    const rows = [
      { email: 'ada@example.com', name: 'Ada' },
      { email: 'bob@example.com', name: 'Bob' },
      { email: 'ADA@example.com', name: 'Ada Upper' },
    ];
    const filtered = filterAttendeesByActiveConsent(rows, active);
    expect(filtered.map((r) => r.name)).toEqual(['Ada', 'Ada Upper']);
  });
});

describe('recordSponsorDataSharingConsent (evidence capture)', () => {
  it('writes evidence with text, version, ip, scope, and granted', async () => {
    const db = makeDb({});
    const text = buildSponsorConsentText('DemoCon');
    const scope = buildDefaultSponsorConsentScope({
      sponsorTierIds: ['tier_gold'],
    });

    const row = await recordSponsorDataSharingConsent(db, {
      eventId: 'evt_1',
      attendeeEmail: 'Ada@Example.com',
      clerkUserId: 'user_ada',
      granted: true,
      consentText: text,
      consentVersion: SPONSOR_CONSENT_VERSION,
      scope,
      sourceIp: '198.51.100.20',
    });

    expect(row.attendeeEmail).toBe('ada@example.com');
    expect(row.granted).toBe(true);
    expect(row.consentText).toBe(text);
    expect(row.consentVersion).toBe(SPONSOR_CONSENT_VERSION);
    expect(row.sourceIp).toBe('198.51.100.20');
    expect(row.purpose).toBe(SPONSOR_DATA_SHARING_PURPOSE);
    expect(row.scope).toEqual(scope);
    expect(db.attendeeConsent.create).toHaveBeenCalledOnce();
  });

  it('records refusal (granted=false) as evidence without active consent', async () => {
    const db = makeDb({});
    const row = await recordSponsorDataSharingConsent(db, {
      eventId: 'evt_1',
      attendeeEmail: 'bob@example.com',
      granted: false,
      eventName: 'DemoCon',
      sourceIp: '198.51.100.30',
    });
    expect(row.granted).toBe(false);
    expect(isActiveSponsorConsent(row)).toBe(false);
    expect(row.consentText).toContain('DemoCon');
  });
});

describe('withdrawSponsorDataSharingConsent', () => {
  it('sets withdrawnAt and keeps the row as evidence', async () => {
    const active = makeConsent({ id: 'c_active', granted: true });
    const db = makeDb({ consents: [active] });

    const result = await withdrawSponsorDataSharingConsent(db, {
      eventId: 'evt_1',
      attendeeEmail: 'ada@example.com',
      clerkUserId: 'user_1',
      withdrawnAt: new Date('2026-07-10T00:00:00.000Z'),
    });

    expect(result.withdrawnCount).toBe(1);
    expect(result.consentIds).toEqual(['c_active']);
    const updated = db._consents().find((c) => c.id === 'c_active');
    expect(updated?.withdrawnAt?.toISOString()).toBe(
      '2026-07-10T00:00:00.000Z'
    );
    expect(updated?.granted).toBe(true); // grant history preserved
    expect(isActiveSponsorConsent(updated!)).toBe(false);
  });

  it('is a no-op when no active consent exists', async () => {
    const refused = makeConsent({ granted: false });
    const db = makeDb({ consents: [refused] });
    const result = await withdrawSponsorDataSharingConsent(db, {
      eventId: 'evt_1',
      attendeeEmail: 'ada@example.com',
    });
    expect(result.withdrawnCount).toBe(0);
  });
});

describe('discloseConsenteeAttendees (consent-gated + audit)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes ONLY currently-consented attendees and writes AuditLog', async () => {
    const consented = makeConsent({
      id: 'c_ada',
      attendeeEmail: 'ada@example.com',
      granted: true,
      withdrawnAt: null,
    });
    const refused = makeConsent({
      id: 'c_bob',
      attendeeEmail: 'bob@example.com',
      granted: false,
    });
    const withdrawn = makeConsent({
      id: 'c_cara',
      attendeeEmail: 'cara@example.com',
      granted: true,
      withdrawnAt: new Date('2026-07-05'),
      grantedAt: new Date('2026-06-01'),
    });

    const db = makeDb({
      consents: [consented, refused, withdrawn],
      registrations: [
        {
          id: 'reg_ada',
          firstName: 'Ada',
          lastName: 'Rivera',
          email: 'ada@example.com',
          organization: 'Analytical Engines',
          jobTitle: 'Mathematician',
        },
        {
          id: 'reg_bob',
          firstName: 'Bob',
          lastName: 'Builder',
          email: 'bob@example.com',
          organization: null,
          jobTitle: null,
        },
        {
          id: 'reg_cara',
          firstName: 'Cara',
          lastName: 'Withdrawn',
          email: 'cara@example.com',
          organization: 'Past Co',
          jobTitle: 'CTO',
        },
        {
          id: 'reg_dan',
          firstName: 'Dan',
          lastName: 'NeverAsked',
          email: 'dan@example.com',
          organization: null,
          jobTitle: null,
        },
      ],
    });

    const result = await discloseConsenteeAttendees(db, {
      eventId: 'evt_1',
      actorId: 'sponsor_user_1',
      eventSponsorId: 'es_1',
      sponsorId: 'sp_1',
      sourceIp: '203.0.113.50',
    });

    expect(result.attendees).toHaveLength(1);
    expect(result.attendees[0].email).toBe('ada@example.com');
    expect(result.attendees[0].registrationId).toBe('reg_ada');
    expect(result.excludedCount).toBe(3);
    expect(result.totalRegistrations).toBe(4);
    expect(result.auditLogId).toBeTruthy();

    const audits = db._audits();
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe('sponsor_attendee.disclose');
    expect(audits[0].actorId).toBe('sponsor_user_1');
    expect(audits[0].entityId).toBe('evt_1');
    const diff = audits[0].diff as {
      attendeeEmails: string[];
      registrationIds: string[];
      attendeeCount: number;
    };
    expect(diff.attendeeEmails).toEqual(['ada@example.com']);
    expect(diff.registrationIds).toEqual(['reg_ada']);
    expect(diff.attendeeCount).toBe(1);
  });

  it('honors withdrawal: withdrawn attendee excluded from disclosure', async () => {
    const grantedThenWithdrawn = [
      makeConsent({
        id: 'c1',
        attendeeEmail: 'ada@example.com',
        granted: true,
        grantedAt: new Date('2026-06-01'),
        withdrawnAt: new Date('2026-07-01'),
      }),
    ];
    const db = makeDb({
      consents: grantedThenWithdrawn,
      registrations: [
        {
          id: 'reg_ada',
          firstName: 'Ada',
          lastName: 'Rivera',
          email: 'ada@example.com',
          organization: null,
          jobTitle: null,
        },
      ],
    });

    const result = await discloseConsenteeAttendees(db, {
      eventId: 'evt_1',
      actorId: 'admin_1',
    });
    expect(result.attendees).toHaveLength(0);
    expect(result.excludedCount).toBe(1);
  });

  it('re-grant after withdrawal restores disclosure eligibility', async () => {
    const history = [
      makeConsent({
        id: 'c_old',
        attendeeEmail: 'ada@example.com',
        granted: true,
        grantedAt: new Date('2026-05-01'),
        withdrawnAt: new Date('2026-06-01'),
        createdAt: new Date('2026-05-01'),
      }),
      makeConsent({
        id: 'c_new',
        attendeeEmail: 'ada@example.com',
        granted: true,
        grantedAt: new Date('2026-07-01'),
        withdrawnAt: null,
        createdAt: new Date('2026-07-01'),
      }),
    ];
    const db = makeDb({
      consents: history,
      registrations: [
        {
          id: 'reg_ada',
          firstName: 'Ada',
          lastName: 'Rivera',
          email: 'ada@example.com',
          organization: null,
          jobTitle: null,
        },
      ],
    });

    const result = await discloseConsenteeAttendees(db, {
      eventId: 'evt_1',
      actorId: 'sponsor_1',
    });
    expect(result.attendees).toHaveLength(1);
    expect(result.attendees[0].consentId).toBe('c_new');
  });

  it('consentedAttendeesToCsv only serializes disclosed rows', () => {
    const csv = consentedAttendeesToCsv([
      {
        registrationId: 'r1',
        firstName: 'Ada',
        lastName: 'Rivera',
        email: 'ada@example.com',
        organization: 'Analytical, Engines',
        jobTitle: 'Mathematician',
        consentId: 'c1',
      },
    ]);
    expect(csv).toContain('firstName,lastName,email');
    expect(csv).toContain('ada@example.com');
    expect(csv).toContain('"Analytical, Engines"');
    expect(csv).not.toContain('bob@');
  });
});

describe('loadActiveConsentEmailSet', () => {
  it('returns only emails with latest active consent', async () => {
    const db = makeDb({
      consents: [
        makeConsent({
          id: '1',
          attendeeEmail: 'yes@example.com',
          granted: true,
          grantedAt: new Date('2026-07-01'),
        }),
        makeConsent({
          id: '2',
          attendeeEmail: 'no@example.com',
          granted: false,
          grantedAt: new Date('2026-07-01'),
        }),
        makeConsent({
          id: '3',
          attendeeEmail: 'out@example.com',
          granted: true,
          withdrawnAt: new Date('2026-07-02'),
          grantedAt: new Date('2026-07-01'),
        }),
      ],
    });
    const set = await loadActiveConsentEmailSet(db, 'evt_1');
    expect([...set]).toEqual(['yes@example.com']);
  });

});


describe('currentBadgeScanSharing', () => {
  const at = (iso: string) => new Date(iso);
  const row = (purpose: string, granted: boolean, iso: string, withdrawnAt: Date | null = null) => ({
    id: `${purpose}-${iso}`,
    purpose,
    granted,
    withdrawnAt,
    grantedAt: at(iso),
    createdAt: at(iso),
  });

  it('keeps it off for a holder never shown the disclosure: no consent rows at all', () => {
    // Owner decision 2026-11-24 (#329 r4683956811, r4685397998): a transfer
    // recipient, an Eventbrite import, or a registration made outside the
    // forms has no rows, so scans share nothing until they turn it on.
    expect(currentBadgeScanSharing([])).toEqual({ sharing: false, basis: 'not-disclosed', choice: null });
  });

  it('shares when the attendee agreed to share with every sponsor and made no badge-scan choice', () => {
    expect(currentBadgeScanSharing([row('sponsor_data_sharing', true, '2026-11-01')])).toEqual({
      sharing: true,
      basis: 'sponsor-sharing-granted',
      choice: null,
    });
  });

  it('keeps it off for an earlier refusal or withdrawal of sponsor sharing', () => {
    for (const declined of [
      row('sponsor_data_sharing', false, '2026-11-01'),
      row('sponsor_data_sharing', true, '2026-11-01', at('2026-11-02')),
    ]) {
      expect(currentBadgeScanSharing([declined])).toEqual({
        sharing: false,
        basis: 'sponsor-sharing-declined',
        choice: null,
      });
    }
  });

  it('lets the latest badge-scan choice decide over sponsor sharing', () => {
    const result = currentBadgeScanSharing([
      row('sponsor_data_sharing', false, '2026-11-01'),
      row('sponsor_badge_scan', false, '2026-11-02'),
      row('sponsor_badge_scan', true, '2026-11-03'),
    ]);
    expect(result).toEqual({ sharing: true, basis: 'choice', choice: { granted: true, grantedAt: at('2026-11-03') } });
    expect(
      currentBadgeScanSharing([
        row('sponsor_data_sharing', true, '2026-11-05'),
        row('sponsor_badge_scan', false, '2026-11-02'),
      ]).sharing
    ).toBe(false);
  });

  it('names the event in the disclosure', () => {
    expect(buildBadgeScanDisclosureText('All Things AI 2027')).toMatch(/^When you let a sponsor scan your badge at All Things AI 2027,/);
    expect(buildBadgeScanDisclosureText('  ')).toMatch(/at this event,/);
  });
});
