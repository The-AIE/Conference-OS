/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  consentScopeCoversTier,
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
      sponsorTierId: 'tier_gold',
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
      sponsorTierId: null,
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
      sponsorTierId: null,
    });
    expect(result.attendees).toHaveLength(1);
    expect(result.attendees[0].consentId).toBe('c_new');
  });

  it("leaves out attendees whose grant doesn't cover the receiving sponsor's tier", async () => {
    const reg = (id: string, email: string) => ({
      id,
      firstName: id,
      lastName: 'Test',
      email,
      organization: null,
      jobTitle: null,
    });
    const db = makeDb({
      consents: [
        makeConsent({ id: 'c_gold', attendeeEmail: 'gold@example.com', scope: { sponsorTierIds: ['tier_gold'] } }),
        makeConsent({ id: 'c_all', attendeeEmail: 'all@example.com', scope: { sponsorTierIds: 'all' } }),
      ],
      registrations: [reg('reg_gold', 'gold@example.com'), reg('reg_all', 'all@example.com')],
    });

    const result = await discloseConsenteeAttendees(db, {
      eventId: 'evt_1',
      actorId: 'silver_sponsor_user',
      eventSponsorId: 'es_silver',
      sponsorTierId: 'tier_silver',
    });

    expect(result.attendees.map((a) => a.email)).toEqual(['all@example.com']);
    expect(result.excludedCount).toBe(1);
    const diff = db._audits()[0].diff as { attendeeEmails: string[]; sponsorTierId: string };
    expect(diff.attendeeEmails).toEqual(['all@example.com']);
    expect(diff.sponsorTierId).toBe('tier_silver');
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

  it("keeps only grants whose scope covers the receiving sponsor's tier", async () => {
    const db = makeDb({
      consents: [
        makeConsent({ id: '1', attendeeEmail: 'all@example.com', scope: { sponsorTierIds: 'all' } }),
        makeConsent({ id: '2', attendeeEmail: 'gold@example.com', scope: { sponsorTierIds: ['tier_gold'] } }),
        makeConsent({ id: '3', attendeeEmail: 'plat@example.com', scope: { sponsorTierIds: ['tier_plat'] } }),
        makeConsent({ id: '4', attendeeEmail: 'legacy@example.com', scope: null }),
      ],
    });
    const forGold = await loadActiveConsentEmailSet(db, 'evt_1', { sponsorTierId: 'tier_gold' });
    expect([...forGold].sort()).toEqual(['all@example.com', 'gold@example.com', 'legacy@example.com']);
  });
});

describe('consentScopeCoversTier', () => {
  it("covers every tier for 'all', a legacy grant with no scope, or a scope with no tier list", () => {
    expect(consentScopeCoversTier({ sponsorTierIds: 'all' }, 'tier_x')).toBe(true);
    expect(consentScopeCoversTier({ sponsorTierIds: 'all' }, null)).toBe(true);
    expect(consentScopeCoversTier(null, 'tier_x')).toBe(true);
    expect(consentScopeCoversTier({ purpose: 'sponsor_data_sharing' }, 'tier_x')).toBe(true);
  });

  it('covers only listed tiers, and no tierless sponsor, when the scope lists tiers', () => {
    const scope = buildDefaultSponsorConsentScope({ sponsorTierIds: ['tier_gold'] });
    expect(consentScopeCoversTier(scope, 'tier_gold')).toBe(true);
    expect(consentScopeCoversTier(scope, 'tier_silver')).toBe(false);
    expect(consentScopeCoversTier(scope, null)).toBe(false);
    expect(consentScopeCoversTier({ sponsorTierIds: [] }, 'tier_gold')).toBe(false);
  });

  it('covers nobody when the scope is malformed', () => {
    expect(consentScopeCoversTier('all', 'tier_gold')).toBe(false);
    expect(consentScopeCoversTier(['tier_gold'], 'tier_gold')).toBe(false);
    expect(consentScopeCoversTier({ sponsorTierIds: 'tier_gold' }, 'tier_gold')).toBe(false);
  });
});
