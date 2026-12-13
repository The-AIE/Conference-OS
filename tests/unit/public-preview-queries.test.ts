/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(), queryRaw: vi.fn(),
  sessionFindMany: vi.fn(),
  sessionCount: vi.fn(),
  sponsorFindMany: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventAttendeeOrganizationFindMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    event: { findMany: mocks.eventFindMany },
    session: { fields: { startTime: 'startTime' }, findMany: mocks.sessionFindMany, count: mocks.sessionCount },
    sponsor: { findMany: mocks.sponsorFindMany },
    eventSponsor: { findMany: mocks.eventSponsorFindMany },
    eventAttendeeOrganization: {
      findMany: mocks.eventAttendeeOrganizationFindMany,
    },
    $transaction: mocks.transaction,
  },
}));

import { MAX_FEATURED_SPEAKER_NAMES } from '@/lib/organization-homepage-write';
import { publicEventSponsorWhere } from '@/lib/public-sponsors';
import {
  PUBLIC_PREVIEW_BUDGETS,
  attendeeOrganizationsOrderBy,
  communityPartnerTierWhere,
  decodePreviewCursor,
  encodePreviewCursor,
  loadEventAttendeeOrganizationsPage,
  loadEventCommunityPartners,
  countEventPublishedSessions,
  loadEventFeaturedKeynotes,
  loadEventFeaturedSessions,
  loadEventFeaturedSpeakers,
  loadEventPaidSponsors,
  loadPastEventsPage,
  loadPastSpeakerSessionsPreview,
  loadSitewideSponsorsPreview,
  loadUpcomingEventsPage,
  paginateAttendeeOrgsInMemory,
  paidSponsorsOrderBy,
  pastEventsOrderBy,
  sitewideSponsorsOrderBy,
  upcomingEventsOrderBy,
} from '@/lib/public-preview-queries';

describe('public preview query shapes (#1698)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindMany.mockResolvedValue([]);
    mocks.queryRaw.mockResolvedValue([]);
    mocks.sessionFindMany.mockResolvedValue([]);
    mocks.sessionCount.mockResolvedValue(0);
    mocks.sponsorFindMany.mockResolvedValue([]);
    mocks.eventSponsorFindMany.mockResolvedValue([]);
    mocks.eventAttendeeOrganizationFindMany.mockResolvedValue([]);
    mocks.transaction.mockImplementation(
      async (
        fn: (tx: {
          eventSponsor: { findMany: typeof mocks.eventSponsorFindMany };
        }) => Promise<unknown>
      ) => fn({ eventSponsor: { findMany: mocks.eventSponsorFindMany } })
    );
  });

  it('bounds upcoming events at 7 fetched, ordered by (startDate, id)', async () => {
    await loadUpcomingEventsPage({ now: new Date('2026-08-29T00:00:00.000Z') });
    expect(mocks.eventFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: PUBLIC_PREVIEW_BUDGETS.upcomingEvents.fetched,
        orderBy: upcomingEventsOrderBy(),
        where: { AND: [publicEventListingWhere(), {
          status: 'PUBLISHED',
          endDate: { gte: new Date('2026-08-29T00:00:00.000Z') },
        }] },
      })
    );
    expect(PUBLIC_PREVIEW_BUDGETS.upcomingEvents).toEqual({
      shown: 6,
      fetched: 7,
    });
  });

  it('bounds archive events at 7 fetched, ordered by (startDate DESC, id DESC)', async () => {
    await loadPastEventsPage();
    expect(mocks.eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: PUBLIC_PREVIEW_BUDGETS.pastEvents.fetched,
        orderBy: pastEventsOrderBy(),
        where: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
      })
    );
  });

  it('bounds the all-years sponsor roster and selects only public display data', async () => {
    await loadSitewideSponsorsPreview();
    expect(mocks.sponsorFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: PUBLIC_PREVIEW_BUDGETS.sitewideSponsors.fetched,
        orderBy: sitewideSponsorsOrderBy(),
        select: {
          id: true, companyName: true, logoUrl: true, website: true,
          events: {
            where: { event: { AND: [publicEventListingWhere(), { status: { in: ['PUBLISHED', 'COMPLETED'] } }] } },
            orderBy: [{ event: { startDate: 'desc' } }, { id: 'asc' }],
            take: 1,
            select: { event: { select: { startDate: true } } },
          },
        },
      })
    );
  });

  it('deduplicates the same organization across years past the old 24-row boundary and keeps the newer logo', async () => {
    const sponsor = (id: string, companyName: string, year: number) => ({
      id, companyName, website: null, logoUrl: `/logos/${id}.png`,
      events: [{ event: { startDate: new Date(Date.UTC(year, 3, 1)) } }],
    });
    mocks.sponsorFindMany.mockResolvedValue([
      sponsor('old', 'Acme', 2025),
      ...Array.from({ length: 35 }, (_, i) => sponsor(`company-${i}`, `Company ${i}`, 2026)),
      sponsor('new', 'Acme', 2026),
    ]);
    const page = await loadSitewideSponsorsPreview();
    expect(page.items).toHaveLength(36);
    expect(page.items.some((row) => row.id === 'old')).toBe(false);
    expect(page.items.find((row) => row.id === 'new')?.logoUrl).toBe('/logos/new.png');
    expect(page.truncated).toBe(false);
    expect(page.items.every((row) => !('events' in row))).toBe(true);
  });

  it('reports an exhausted source budget even when repeats reduce the displayed count', async () => {
    mocks.sponsorFindMany.mockResolvedValue(Array.from({ length: PUBLIC_PREVIEW_BUDGETS.sitewideSponsors.fetched }, (_, i) => ({
      id: `duplicate-${i}`, companyName: 'Acme', logoUrl: '/acme.png', events: [],
    })));
    const page = await loadSitewideSponsorsPreview();
    expect(page.items).toHaveLength(1);
    expect(page.truncated).toBe(true);
  });

  it('leaves headroom for repeated yearly rows before the unique display cap', async () => {
    mocks.sponsorFindMany.mockResolvedValue([
      ...Array.from({ length: 700 }, (_, i) => ({
        id: `duplicate-${i}`, companyName: 'Acme', logoUrl: '/acme.png', events: [],
      })),
      { id: 'zebra', companyName: 'Zebra', logoUrl: '/zebra.png', events: [] },
    ]);
    const page = await loadSitewideSponsorsPreview();
    expect(page.items.map((row) => row.companyName)).toEqual(['Acme', 'Zebra']);
    expect(page.truncated).toBe(false);
    expect(mocks.sponsorFindMany.mock.calls[0][0].take).toBeGreaterThan(701);
  });

  it('bounds past speakers at 13 fetched', async () => {
    await loadPastSpeakerSessionsPreview();
    expect(mocks.sessionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: PUBLIC_PREVIEW_BUDGETS.pastSpeakers.fetched,
        distinct: ['speakerName'],
        select: expect.objectContaining({ speakerBlurb: true }),
      })
    );
  });

  it('skips session/speaker/keynote queries when the schedule is draft', async () => {
    const input = {
      eventId: 'evt-1',
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-02T00:00:00.000Z'),
      scheduleStatus: 'DRAFT' as const,
    };
    await expect(loadEventFeaturedSessions(input)).resolves.toEqual([]);
    await expect(
      loadEventFeaturedSpeakers({
        eventId: input.eventId,
        startDate: input.startDate,
        endDate: input.endDate,
        scheduleStatus: input.scheduleStatus,
      })
    ).resolves.toEqual([]);
    await expect(
      loadEventFeaturedKeynotes({
        eventId: input.eventId,
        scheduleStatus: input.scheduleStatus,
      })
    ).resolves.toEqual([]);
    expect(mocks.sessionFindMany).not.toHaveBeenCalled();
  });

  it('bounds featured sessions/keynotes/speakers at 6/6/8 and gates the window in where', async () => {
    const startDate = new Date('2026-09-01T00:00:00.000Z');
    const endDate = new Date('2026-09-03T00:00:00.000Z');
    await loadEventFeaturedSessions({
      eventId: 'evt-1',
      startDate,
      endDate,
      scheduleStatus: 'PUBLISHED',
    });
    await loadEventFeaturedKeynotes({
      eventId: 'evt-1',
      scheduleStatus: 'PUBLISHED',
    });
    await loadEventFeaturedSpeakers({
      eventId: 'evt-1',
      startDate,
      endDate,
      scheduleStatus: 'PUBLISHED',
    });

    expect(mocks.sessionFindMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        take: 6,
        where: {
          eventId: 'evt-1',
          isPublished: true,
          startTime: { gte: startDate },
          endTime: { gt: 'startTime', lte: endDate },
        },
        orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
      })
    );
    expect(mocks.sessionFindMany.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        take: 6,
        where: {
          eventId: 'evt-1',
          isPublished: true,
          isFeatured: true,
        },
      })
    );
    const query = mocks.queryRaw.mock.calls[0][0];
    expect(Buffer.byteLength(JSON.stringify(query.values))).toBeLessThan(20000); expect(Buffer.byteLength(query.text)).toBeLessThan(4096);
    expect(query.text).toContain('SELECT DISTINCT ON (person_key)'); expect(query.text).toContain(`AND (btrim(coalesce(s."speakerName", ''), r.ws) <> '' OR p.id IS NOT NULL)`);
    expect(query.text).toMatch(/LIMIT \$\d+/);
    expect(query.values.at(-1)).toBe(8);
    expect(query.text).toContain('s."isPublished" = true');
    expect(query.text).toContain('s."endTime" > s."startTime"');
    expect(query.text).toContain('s."startTime" >=');
    expect(query.text).toContain('s."endTime" <=');
    expect(query.text).toContain('ORDER BY person_key,');
    expect(query.values).toEqual(expect.arrayContaining(['evt-1', startDate, endDate, 'BREAK', 'LUNCH', 'NETWORKING']));
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
  });

  it('counts published sessions with prisma.session.count, not a row fetch', async () => {
    mocks.sessionCount.mockResolvedValue(42);
    await expect(countEventPublishedSessions('evt-1')).resolves.toBe(42);
    expect(mocks.sessionCount).toHaveBeenCalledTimes(1);
    expect(mocks.sessionCount).toHaveBeenCalledWith({
      where: { eventId: 'evt-1', isPublished: true },
    });
    expect(mocks.sessionFindMany).not.toHaveBeenCalled();
  });

  it('reuses publicEventSponsorWhere for paid and community-partner reads', async () => {
    await loadEventPaidSponsors('evt-1');
    await loadEventCommunityPartners('evt-1');
    const publicWhere = publicEventSponsorWhere();
    expect(mocks.eventSponsorFindMany).toHaveBeenCalledTimes(3);
    expect(mocks.eventSponsorFindMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        take: 12,
        orderBy: paidSponsorsOrderBy(),
        where: {
          AND: [
            publicWhere,
            {
              eventId: 'evt-1',
              NOT: { tier: communityPartnerTierWhere() },
              tier: { kind: 'ORGANIZING' },
            },
          ],
        },
      })
    );
    expect(mocks.eventSponsorFindMany.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        take: 12,
        orderBy: paidSponsorsOrderBy(),
        where: {
          AND: [
            publicWhere,
            {
              eventId: 'evt-1',
              NOT: { tier: communityPartnerTierWhere() },
              tier: { kind: { not: 'ORGANIZING' } },
            },
          ],
        },
      })
    );
    expect(mocks.eventSponsorFindMany.mock.calls[2][0]).toEqual(
      expect.objectContaining({
        take: 12,
        where: {
          AND: [
            publicWhere,
            {
              eventId: 'evt-1',
              tier: communityPartnerTierWhere(),
            },
          ],
        },
      })
    );
  });

  it('never excludes ORGANIZING sponsors behind later displayOrder LEVEL rows at take:12', async () => {
    const organizing = [
      {
        id: 'org-late',
        tier: { kind: 'ORGANIZING', displayOrder: 50 },
        sponsor: { companyName: 'Zeta Organizing' },
      },
    ];
    const levels = Array.from({ length: 15 }, (_, i) => ({
      id: `level-${String(i).padStart(2, '0')}`,
      tier: { kind: 'LEVEL', displayOrder: i },
      sponsor: { companyName: `Alpha ${String(i).padStart(2, '0')}` },
    }));

    type PaidFindManyArgs = {
      take?: number;
      where?: { AND?: Array<{ tier?: { kind?: unknown } }> };
    };
    mocks.eventSponsorFindMany.mockImplementation(
      async (args: PaidFindManyArgs) => {
        const kind = args.where?.AND?.[1]?.tier?.kind;
        const take = args.take ?? 0;
        expect(take).toBeLessThanOrEqual(
          PUBLIC_PREVIEW_BUDGETS.paidSponsors.fetched
        );
        if (kind === 'ORGANIZING') {
          return organizing.slice(0, take);
        }
        if (
          typeof kind === 'object' &&
          kind !== null &&
          'not' in kind &&
          (kind as { not: unknown }).not === 'ORGANIZING'
        ) {
          return levels.slice(0, take);
        }
        throw new Error(
          `unexpected paid-sponsor kind filter: ${JSON.stringify(kind)}`
        );
      }
    );

    const result = await loadEventPaidSponsors('evt-1');

    expect(mocks.eventSponsorFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.eventSponsorFindMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        take: PUBLIC_PREVIEW_BUDGETS.paidSponsors.fetched,
        orderBy: paidSponsorsOrderBy(),
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              eventId: 'evt-1',
              tier: { kind: 'ORGANIZING' },
            }),
          ]),
        }),
      })
    );
    expect(mocks.eventSponsorFindMany.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        take: 11,
        orderBy: paidSponsorsOrderBy(),
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              eventId: 'evt-1',
              tier: { kind: { not: 'ORGANIZING' } },
            }),
          ]),
        }),
      })
    );
    expect(result).toHaveLength(12);
    expect(result.map((row) => row.id)).toEqual([
      'org-late',
      ...levels.slice(0, 11).map((row) => row.id),
    ]);
    expect(result.some((row) => row.tier.kind === 'ORGANIZING')).toBe(true);
  });

  it('bounds attendee orgs at 17 fetched, ordered by (displayOrder, createdAt, id)', async () => {
    await loadEventAttendeeOrganizationsPage({ eventId: 'evt-1' });
    expect(mocks.eventAttendeeOrganizationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: PUBLIC_PREVIEW_BUDGETS.attendeeOrganizations.fetched,
        orderBy: attendeeOrganizationsOrderBy(),
        where: { eventId: 'evt-1' },
      })
    );
  });

  it('treats a malformed attendee-org cursor as the first page', async () => {
    await loadEventAttendeeOrganizationsPage({
      eventId: 'evt-1',
      cursor: 'not-valid!!!',
    });
    expect(mocks.eventAttendeeOrganizationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: 'evt-1' },
      })
    );
  });

  it('keeps a curated past speaker who sorts after the alphabetical top-N', async () => {
    const budget = PUBLIC_PREVIEW_BUDGETS.pastSpeakers.fetched;
    const alpha = Array.from({ length: budget }, (_, i) => ({
      id: `alpha-${String(i).padStart(2, '0')}`,
      speakerName: `Alpha ${String(i).padStart(2, '0')}`,
      speakerTitle: 'Speaker',
      speakerCompany: 'Acme',
      speakerPhoto: `https://example.com/a${i}.jpg`,
      event: { slug: 'past-event' },
    }));
    const zed = {
      id: 'zed-curated',
      speakerName: 'Zed Curated',
      speakerTitle: 'Keynote',
      speakerCompany: 'Zeta',
      speakerPhoto: 'https://example.com/zed.jpg',
      event: { slug: 'past-event' },
    };

    type SpeakerFindManyArgs = {
      take?: number;
      where?: { speakerName?: { in?: string[]; notIn?: string[] } };
    };
    mocks.sessionFindMany.mockImplementation(
      async (args: SpeakerFindManyArgs) => {
        const take = args.take ?? 0;
        const filter = args.where?.speakerName;
        if (filter?.in?.includes('Zed Curated')) {
          return [zed].slice(0, take);
        }
        if (Array.isArray(filter?.notIn) && filter.notIn.includes('Zed Curated')) {
          return alpha.slice(0, take);
        }
        throw new Error(
          `unexpected past-speaker filter: ${JSON.stringify(filter)}`
        );
      }
    );

    const result = await loadPastSpeakerSessionsPreview(['Zed Curated']);

    expect(mocks.sessionFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.sessionFindMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        take: 1,
        distinct: ['speakerName'],
        where: expect.objectContaining({
          speakerName: { in: ['Zed Curated'] },
        }),
      })
    );
    expect(mocks.sessionFindMany.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        take: budget - 1,
        where: expect.objectContaining({
          speakerName: expect.objectContaining({
            notIn: ['Zed Curated'],
          }),
        }),
      })
    );
    expect(result.some((row) => row.speakerName === 'Zed Curated')).toBe(true);
    expect(result[0]?.speakerName).toBe('Zed Curated');
  });

  describe('curated past speakers keep the organizer order past the budget', () => {
    type PastSpeakerFixture = {
      id: string;
      speakerName: string;
      speakerPhoto: string | null;
    };
    type SpeakerFindManyArgs = {
      take?: number;
      distinct?: string[];
      where?: {
        speakerPhoto?: { not: null };
        speakerName?: { in?: string[]; notIn?: string[]; not?: null };
      };
      orderBy?: unknown;
    };

    const speaker = (
      speakerName: string,
      photo = true
    ): PastSpeakerFixture => ({
      id: `s-${speakerName.toLowerCase().replace(/\s+/g, '-')}`,
      speakerName,
      speakerPhoto: photo ? `https://example.com/${speakerName}.jpg` : null,
    });

    /**
     * Minimal Postgres stand-in for the past-speaker findMany: honors the
     * name filter, the photo filter, `distinct: ['speakerName']`, the
     * `(speakerName asc, id asc)` order, and `take` — so a loader that lets
     * alphabetical order pick the curated survivors fails here the way it
     * fails against a real database.
     */
    function mockSessionTable(rows: PastSpeakerFixture[]) {
      mocks.sessionFindMany.mockImplementation(
        async (args: SpeakerFindManyArgs) => {
          const filter = args.where?.speakerName ?? {};
          const seen = new Set<string>();
          return rows
            .filter((row) => !args.where?.speakerPhoto || row.speakerPhoto !== null)
            .filter((row) => !filter.in || filter.in.includes(row.speakerName))
            .filter((row) => !filter.notIn || !filter.notIn.includes(row.speakerName))
            .sort(
              (a, b) =>
                a.speakerName.localeCompare(b.speakerName) ||
                a.id.localeCompare(b.id)
            )
            .filter((row) => {
              if (seen.has(row.speakerName)) return false;
              seen.add(row.speakerName);
              return true;
            })
            .slice(0, args.take);
        }
      );
    }

    const alphaNames = (count: number) =>
      Array.from({ length: count }, (_, i) => `Alpha ${String(i).padStart(2, '0')}`);

    it('keeps an alphabetically-last curated speaker, first, when 13+ are curated', async () => {
      const { shown, fetched } = PUBLIC_PREVIEW_BUDGETS.pastSpeakers;
      const curatedNames = ['Zoe Zed', ...alphaNames(fetched + 1)];
      mockSessionTable([...curatedNames, 'Aaron Uncurated'].map((n) => speaker(n)));

      const result = await loadPastSpeakerSessionsPreview(curatedNames);

      expect(mocks.sessionFindMany).toHaveBeenCalledTimes(1);
      expect(mocks.sessionFindMany.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          take: curatedNames.length,
          where: expect.objectContaining({
            speakerName: { in: curatedNames },
          }),
        })
      );
      expect(result).toHaveLength(shown);
      expect(result[0]?.speakerName).toBe('Zoe Zed');
      expect(result.map((row) => row.speakerName)).toEqual(
        curatedNames.slice(0, shown)
      );
    });

    it('skips duplicates and photo-less names without shifting later curated names out', async () => {
      const { shown } = PUBLIC_PREVIEW_BUDGETS.pastSpeakers;
      const eligible = ['Zoe Zed', 'Yuri Late', ...alphaNames(shown - 2)];
      const curatedNames = [
        'Zoe Zed',
        'Zoe Zed',
        'No Photo One',
        'Yuri Late',
        'Missing Entirely',
        ...alphaNames(shown - 2),
        'No Photo Two',
        'Zz Overflow',
      ];
      mockSessionTable([
        ...eligible.map((n) => speaker(n)),
        speaker('No Photo One', false),
        speaker('No Photo Two', false),
        speaker('Zz Overflow'),
        // A second session for a curated speaker must not take a second slot.
        { ...speaker('Zoe Zed'), id: 's-zoe-zed-2' },
      ]);

      const result = await loadPastSpeakerSessionsPreview(curatedNames);

      const uniqueNames = [...new Set(curatedNames)];
      expect(mocks.sessionFindMany).toHaveBeenCalledTimes(1);
      expect(mocks.sessionFindMany.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          take: uniqueNames.length,
          where: expect.objectContaining({
            speakerName: { in: uniqueNames },
          }),
        })
      );
      expect(result.map((row) => row.speakerName)).toEqual(eligible);
      expect(result.map((row) => row.id)).not.toContain('s-zoe-zed-2');
    });

    it('bounds the curated lookup at MAX_FEATURED_SPEAKER_NAMES for legacy rows', async () => {
      const curatedNames = Array.from(
        { length: MAX_FEATURED_SPEAKER_NAMES + 10 },
        (_, i) => `Legacy ${String(i).padStart(3, '0')}`
      );
      mockSessionTable(curatedNames.map((n) => speaker(n)));

      await loadPastSpeakerSessionsPreview(curatedNames);

      const args = mocks.sessionFindMany.mock.calls[0][0] as SpeakerFindManyArgs;
      expect(args.take).toBe(MAX_FEATURED_SPEAKER_NAMES);
      expect(args.where?.speakerName?.in).toEqual(
        curatedNames.slice(0, MAX_FEATURED_SPEAKER_NAMES)
      );
    });

    it('leaves the uncurated query byte-identical', async () => {
      const { shown, fetched } = PUBLIC_PREVIEW_BUDGETS.pastSpeakers;
      mockSessionTable(alphaNames(fetched + 5).map((n) => speaker(n)));
      const expectedArgs = JSON.stringify({
        where: {
          isPublished: true,
          speakerName: { not: null },
          speakerPhoto: { not: null },
          event: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
        },
        select: {
          id: true,
          title: true,
          speakerName: true,
          speakerTitle: true,
          speakerCompany: true,
          speakerBlurb: true,
          speakerPhoto: true,
          speakerClerkUserId: true,
          event: { select: { slug: true, scheduleStatus: true } },
        },
        distinct: ['speakerName'],
        orderBy: [{ speakerName: 'asc' }, { id: 'asc' }],
        take: fetched,
      });

      for (const input of [undefined, [], ['   ', '']]) {
        mocks.sessionFindMany.mockClear();
        const result = await loadPastSpeakerSessionsPreview(input);
        expect(mocks.sessionFindMany).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(mocks.sessionFindMany.mock.calls[0][0])).toBe(
          expectedArgs
        );
        expect(result.map((row) => row.speakerName)).toEqual(
          alphaNames(shown)
        );
      }
    });
  });

  it('dedupes featured speakers case/whitespace-insensitively and backfills the budget', async () => {
    const budget = PUBLIC_PREVIEW_BUDGETS.featuredSpeakers.shown;
    function session(name: string) {
      return {
        startTime: new Date('2026-09-01T10:00:00.000Z'),
        endTime: new Date('2026-09-01T11:00:00.000Z'),
        speakerName: name,
        speakerPhoto: `https://example.com/${name.trim()}.jpg`,
        speakerTitle: 'Speaker',
        speakerCompany: 'Acme',
        sessionType: 'KEYNOTE',
        speakerClerkUserId: null,
        speakers: [],
        cfpSubmission: { jobTitle: 'Speaker', organization: 'Acme' },
      };
    }
    // Deduplicate the bounded source rows before the eight-card display limit.
    const rows = [
      session('Ada'),
      session(' Ada '),
      session('Bob'),
      session('Cara'),
      session('Dan'),
      session('Eve'),
      session('Fay'),
      session('Gus'),
      session('Hal'),
      session('Zoe'),
    ];
    mocks.queryRaw.mockResolvedValue(rows.map(row => ({ name: row.speakerName, photo: row.speakerPhoto, title: row.speakerTitle, company: row.speakerCompany })));

    const result = await loadEventFeaturedSpeakers({
      eventId: 'evt-1',
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-02T00:00:00.000Z'),
      scheduleStatus: 'PUBLISHED',
    });

    expect(mocks.queryRaw.mock.calls[0][0].text).toMatch(/LIMIT \$\d+/);
    expect(mocks.queryRaw.mock.calls[0][0].values.at(-1)).toBe(8);
    expect(mocks.sessionFindMany).not.toHaveBeenCalled();
    expect(result).toHaveLength(budget);
    expect(result.filter((row) => row.name.toLowerCase() === 'ada')).toHaveLength(
      1
    );
    expect(result.map((row) => row.name)).toEqual([
      'Ada',
      'Bob',
      'Cara',
      'Dan',
      'Eve',
      'Fay',
      'Gus',
      'Hal',
    ]);
    expect(result.some((row) => row.name === 'Zoe')).toBe(false);
  });

  it('reads ORGANIZING and remainder paid sponsors inside one RepeatableRead transaction', async () => {
    const organizingOnly = [
      {
        id: 's-moving',
        tier: { kind: 'ORGANIZING', displayOrder: 1 },
        sponsor: { companyName: 'Acme' },
      },
    ];
    const remainderOnly = [
      {
        id: 's-level',
        tier: { kind: 'LEVEL', displayOrder: 2 },
        sponsor: { companyName: 'Beta' },
      },
    ];
    // Bare-client sequential reads (the old bug): the moving sponsor
    // appears in BOTH result sets after a mid-request tier change.
    mocks.eventSponsorFindMany
      .mockResolvedValueOnce(organizingOnly)
      .mockResolvedValueOnce([
        {
          id: 's-moving',
          tier: { kind: 'LEVEL', displayOrder: 2 },
          sponsor: { companyName: 'Acme' },
        },
        ...remainderOnly,
      ]);

    const txFindMany = vi.fn()
      .mockResolvedValueOnce(organizingOnly)
      .mockResolvedValueOnce(remainderOnly);

    mocks.transaction.mockImplementation(
      async (
        fn: (tx: { eventSponsor: { findMany: typeof txFindMany } }) => Promise<unknown>,
        options?: { isolationLevel?: string }
      ) => {
        expect(options?.isolationLevel).toBe('RepeatableRead');
        return fn({ eventSponsor: { findMany: txFindMany } });
      }
    );

    const result = await loadEventPaidSponsors('evt-1');

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' })
    );
    expect(mocks.eventSponsorFindMany).not.toHaveBeenCalled();
    expect(txFindMany).toHaveBeenCalledTimes(2);
    expect(result.map((row) => row.id)).toEqual(['s-moving', 's-level']);
    expect(result.filter((row) => row.id === 's-moving')).toHaveLength(1);
  });
});

describe('10,000-row attendee-org cursor walk (#1698)', () => {
  const pageSize = PUBLIC_PREVIEW_BUDGETS.attendeeOrganizations.shown;

  function makeRows(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      id: `org-${String(i).padStart(5, '0')}`,
      displayOrder: Math.floor(i / 7),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + i * 1000),
    }));
  }

  it('returns every eligible id exactly once across pages', () => {
    const rows = makeRows(10_000);
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = paginateAttendeeOrgsInMemory(rows, pageSize, cursor);
      expect(page.items.length).toBeLessThanOrEqual(pageSize);
      expect(page.truncated).toBe(page.nextCursor !== null);
      for (const item of page.items) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);

    expect(seen.size).toBe(10_000);
    expect(pages).toBe(Math.ceil(10_000 / pageSize));
  });

  it('continues past a deleted cursor row instead of restarting', () => {
    const rows = makeRows(100);
    const first = paginateAttendeeOrgsInMemory(rows, pageSize, null);
    expect(first.nextCursor).toBeTruthy();
    const remaining = rows.filter((row) => row.id !== first.items.at(-1)?.id);
    const second = paginateAttendeeOrgsInMemory(
      remaining,
      pageSize,
      first.nextCursor
    );
    const firstIds = new Set(first.items.map((row) => row.id));
    for (const item of second.items) {
      expect(firstIds.has(item.id)).toBe(false);
    }
    expect(second.items[0]?.id).not.toBe(rows[0]?.id);
  });

  it('round-trips the ordering-key tuple on the cursor', () => {
    const token = encodePreviewCursor({
      values: ['3', '2026-01-01T00:00:03.000Z'],
      id: 'org-00003',
    });
    expect(decodePreviewCursor(token)).toEqual({
      values: ['3', '2026-01-01T00:00:03.000Z'],
      id: 'org-00003',
    });
    expect(decodePreviewCursor('%%%')).toBeNull();
  });
});

it('does not enumerate Unicode scalars during module initialization', async () => {
  vi.resetModules();
  const fromCodePoint = vi.spyOn(String, 'fromCodePoint');
  try {
    await import('@/lib/public-preview-queries');
    expect(fromCodePoint.mock.calls.length).toBeLessThan(1000);
  } finally { fromCodePoint.mockRestore(); }
});
