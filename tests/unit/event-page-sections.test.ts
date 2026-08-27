/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1213: EventPageSection order + visibility — pure resolver behavior and
 * server-action persistence/auth paths.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SECTION_ORDER,
  buildEventPageDataAvailability,
  resolveEventPageConfig,
  resolveSectionEntries,
  sectionRowsToConfig,
} from '@/lib/event-page-config';

const FALLBACK = {
  name: 'All Things AI 2027',
  description: 'The friendliest AI conference.',
  logoUrl: null,
  bannerUrl: null,
  themeAccentColor: '#ef8b39',
  themePrimaryColor: '#307fe2',
};

const FULL_DATA = buildEventPageDataAvailability({
  hasAboutBody: true,
  hasFeaturedSessions: true,
  hasFeaturedSpeakers: true,
  hasSponsors: true,
  ticketSaleOpen: true,
  cfpOpen: true,
  scholarshipOpen: true,
  hasTracks: true,
  hasSizzleVideo: true,
  hasFeaturedKeynotes: true,
  hasHighlightedReviews: true,
  isCompleted: true,
});

describe('sectionRowsToConfig / resolveSectionEntries (#1213)', () => {
  it('returns null for empty rows so callers can fall back to JSON defaults', () => {
    expect(sectionRowsToConfig([])).toBeNull();
    expect(sectionRowsToConfig(null)).toBeNull();
    expect(sectionRowsToConfig(undefined)).toBeNull();
  });

  it('orders by position and maps isVisible; ignores unknown/stale keys', () => {
    const entries = sectionRowsToConfig([
      { sectionKey: 'speakers', position: 1, isVisible: true },
      { sectionKey: 'legacy-widget', position: 0, isVisible: true },
      { sectionKey: 'hero', position: 0, isVisible: true },
      { sectionKey: 'sponsors', position: 2, isVisible: false },
    ]);
    expect(entries).not.toBeNull();
    expect(entries!.map((e) => e.key).slice(0, 3)).toEqual([
      'hero',
      'speakers',
      'sponsors',
    ]);
    expect(entries!.find((e) => e.key === 'sponsors')?.visible).toBe(false);
    expect(entries!.some((e) => (e.key as string) === 'legacy-widget')).toBe(
      false
    );
    // Missing defaults are still appended so the editor always shows every section.
    expect(entries!.map((e) => e.key)).toEqual(
      expect.arrayContaining([...DEFAULT_SECTION_ORDER])
    );
  });

  it('prefers EventPageSection rows over legacy EventPageConfig.sections JSON', () => {
    const entries = resolveSectionEntries(
      [
        { sectionKey: 'sponsors', position: 0, isVisible: true },
        { sectionKey: 'hero', position: 1, isVisible: true },
      ],
      [
        { key: 'hero', visible: true },
        { key: 'speakers', visible: true },
      ]
    );
    expect(entries.map((e) => e.key).slice(0, 2)).toEqual([
      'sponsors',
      'hero',
    ]);
  });

  it('falls back to legacy JSON when no rows exist', () => {
    const entries = resolveSectionEntries(
      [],
      [
        { key: 'tickets', visible: true },
        { key: 'hero', visible: true },
      ]
    );
    expect(entries.map((e) => e.key).slice(0, 2)).toEqual([
      'tickets',
      'hero',
    ]);
  });
});

describe('resolveEventPageConfig with pageSection rows', () => {
  it('reorders the public page according to EventPageSection rows', () => {
    const resolved = resolveEventPageConfig(
      {
        sections: [
          // Legacy JSON would put hero first — rows must win.
          { key: 'hero', visible: true },
          { key: 'speakers', visible: true },
          { key: 'sponsors', visible: true },
        ],
      },
      FALLBACK,
      {
        hero: true,
        speakers: true,
        sponsors: true,
      },
      'CONFERENCE',
      [
        { sectionKey: 'sponsors', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: true },
        { sectionKey: 'hero', position: 2, isVisible: true },
      ]
    );
    expect(resolved.sections).toEqual(['sponsors', 'speakers', 'hero']);
  });

  it('hides a section when isVisible is false and restores it when true', () => {
    const hidden = resolveEventPageConfig(
      null,
      FALLBACK,
      { hero: true, speakers: true, sponsors: true },
      'CONFERENCE',
      [
        { sectionKey: 'hero', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: false },
        { sectionKey: 'sponsors', position: 2, isVisible: true },
      ]
    );
    expect(hidden.sections).toEqual(['hero', 'sponsors']);
    expect(hidden.sections).not.toContain('speakers');

    const shown = resolveEventPageConfig(
      null,
      FALLBACK,
      { hero: true, speakers: true, sponsors: true },
      'CONFERENCE',
      [
        { sectionKey: 'hero', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: true },
        { sectionKey: 'sponsors', position: 2, isVisible: true },
      ]
    );
    expect(shown.sections).toEqual(['hero', 'speakers', 'sponsors']);
  });

  it('does not crash when rows include unknown/stale section keys', () => {
    expect(() =>
      resolveEventPageConfig(
        null,
        FALLBACK,
        FULL_DATA,
        'CONFERENCE',
        [
          { sectionKey: 'deleted-feature', position: 0, isVisible: true },
          { sectionKey: 'hero', position: 1, isVisible: true },
          { sectionKey: 'not-a-section', position: 2, isVisible: false },
        ]
      )
    ).not.toThrow();

    const resolved = resolveEventPageConfig(
      null,
      FALLBACK,
      { hero: true },
      'CONFERENCE',
      [
        { sectionKey: 'ghost', position: 0, isVisible: true },
        { sectionKey: 'hero', position: 1, isVisible: true },
      ]
    );
    expect(resolved.sections).toContain('hero');
    expect(resolved.sections).not.toContain('ghost');
  });

  it('omits a no-content section when shown, and still omits it when hidden', () => {
    // Speakers have no data (featured speakers empty) even though visible.
    const shownNoContent = resolveEventPageConfig(
      null,
      FALLBACK,
      { hero: true, speakers: false, sponsors: true },
      'CONFERENCE',
      [
        { sectionKey: 'hero', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: true },
        { sectionKey: 'sponsors', position: 2, isVisible: true },
      ]
    );
    expect(shownNoContent.sections).toEqual(['hero', 'sponsors']);
    expect(shownNoContent.sectionEntries.find((e) => e.key === 'speakers'))
      .toMatchObject({ key: 'speakers', visible: true });

    const hiddenNoContent = resolveEventPageConfig(
      null,
      FALLBACK,
      { hero: true, speakers: false, sponsors: true },
      'CONFERENCE',
      [
        { sectionKey: 'hero', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: false },
        { sectionKey: 'sponsors', position: 2, isVisible: true },
      ]
    );
    expect(hiddenNoContent.sections).toEqual(['hero', 'sponsors']);
    expect(
      hiddenNoContent.sectionEntries.find((e) => e.key === 'speakers')?.visible
    ).toBe(false);
  });
});

// ─── Server actions (mocked prisma + auth) ─────────────────

const T0 = new Date('2026-08-09T12:00:00.000Z');
const T1 = new Date('2026-08-09T12:00:01.000Z');
const T0_ISO = T0.toISOString();
const T1_ISO = T1.toISOString();

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  eventPageSectionDeleteMany: vi.fn(),
  eventPageSectionCreateMany: vi.fn(),
  eventPageConfigFindUnique: vi.fn(),
  eventPageConfigFindUniqueOrThrow: vi.fn(),
  eventPageConfigUpdateMany: vi.fn(),
  eventPageConfigCreate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
    },
    eventPageSection: {
      deleteMany: mocks.eventPageSectionDeleteMany,
      createMany: mocks.eventPageSectionCreateMany,
    },
    eventPageConfig: {
      findUnique: mocks.eventPageConfigFindUnique,
      findUniqueOrThrow: mocks.eventPageConfigFindUniqueOrThrow,
      updateMany: mocks.eventPageConfigUpdateMany,
      create: mocks.eventPageConfigCreate,
    },
    $transaction: mocks.transaction,
  },
}));
// Keep settings/actions importable without pulling real integration modules.
vi.mock('@/lib/integrations/slack', () => ({
  normalizeSlackWebhookUrl: vi.fn(),
  sendSlackMessage: vi.fn(),
  SLACK_TRIGGERS: [],
  toSlackSettingsDto: vi.fn(),
}));
vi.mock('@/lib/integrations/discord', () => ({
  normalizeDiscordWebhookUrl: vi.fn(),
  sendDiscordMessage: vi.fn(),
  DISCORD_TRIGGERS: [],
  toDiscordSettingsDto: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  reachedTicketMilestones: vi.fn(() => []),
}));

import {
  reorderEventPageSections,
  setEventPageSectionVisibility,
  updateEventPageConfig,
} from '@/app/(admin)/organizer/events/[slug]/settings/actions';

/** Must match actions.ts EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE (not exportable from "use server"). */
const EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE =
  'Public page sections were updated elsewhere. Reload and try again.';

/** Full known-key list required by reorder. */
const FULL_ORDERED_KEYS = [
  'sponsors',
  'hero',
  'speakers',
  'about',
  'schedule',
  'tickets',
  'cfp',
  'scholarships',
  'tracks',
  'sizzle',
  'keynotes',
  'reviews',
  'recap',
  'travel',
] as const;

const DEFAULT_ROWS = DEFAULT_SECTION_ORDER.map((key, position) => ({
  sectionKey: key,
  position,
  isVisible: true,
}));

/**
 * Interactive-transaction mock that drives the atomic dual-write path.
 * Supports optional in-memory store for interleaving / OCC tests.
 */
function installInteractiveTransaction(options?: {
  /** Mutable store shared across sequential action calls in one test. */
  store?: {
    configUpdatedAt: Date | null;
    configSections: Array<{ key: string; visible: boolean }> | null;
    rows: Array<{
      sectionKey: string;
      position: number;
      isVisible: boolean;
    }>;
  };
}) {
  const store = options?.store;

  mocks.transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        event: {
          update: mocks.eventUpdate,
        },
        eventPageConfig: {
          findUnique: async () => {
            if (store) {
              if (store.configUpdatedAt == null) return null;
              return { updatedAt: store.configUpdatedAt };
            }
            return mocks.eventPageConfigFindUnique();
          },
          findUniqueOrThrow: async () => {
            if (store) {
              return {
                id: 'cfg-1',
                eventId: 'evt-1',
                sections: store.configSections,
                heroHeadline: null,
                heroSubhead: null,
                heroCtaLabel: null,
                heroCtaHref: null,
                aboutBody: null,
                logoUrl: null,
                heroImageUrl: null,
                accentColor: null,
                createdAt: store.configUpdatedAt ?? T0,
                updatedAt: store.configUpdatedAt ?? T0,
              };
            }
            return mocks.eventPageConfigFindUniqueOrThrow();
          },
          updateMany: async (args: {
            where: { eventId: string; updatedAt?: Date };
            data: {
              sections: Array<{ key: string; visible: boolean }>;
              [key: string]: unknown;
            };
          }) => {
            if (store) {
              // Conditional updateMany guard — the concurrency mechanism under test.
              if (
                store.configUpdatedAt == null ||
                args.where.updatedAt?.getTime() !==
                  store.configUpdatedAt.getTime()
              ) {
                return { count: 0 };
              }
              store.configSections = args.data.sections;
              // Advance clock so the next stale write fails.
              store.configUpdatedAt = new Date(
                store.configUpdatedAt.getTime() + 1000
              );
              return { count: 1 };
            }
            return mocks.eventPageConfigUpdateMany(args);
          },
          create: async (args: {
            data: {
              eventId: string;
              sections: Array<{ key: string; visible: boolean }>;
              [key: string]: unknown;
            };
          }) => {
            if (store) {
              if (store.configUpdatedAt != null) {
                const err = new Error('Unique constraint failed') as Error & {
                  code: string;
                };
                err.code = 'P2002';
                throw err;
              }
              store.configSections = args.data.sections;
              store.configUpdatedAt = T0;
              return {
                id: 'cfg-1',
                eventId: args.data.eventId,
                sections: args.data.sections,
                heroHeadline: null,
                heroSubhead: null,
                heroCtaLabel: null,
                heroCtaHref: null,
                aboutBody: null,
                logoUrl: null,
                heroImageUrl: null,
                accentColor: null,
                createdAt: T0,
                updatedAt: T0,
              };
            }
            return mocks.eventPageConfigCreate(args);
          },
        },
        eventPageSection: {
          deleteMany: async (args: { where: { eventId: string } }) => {
            if (store) {
              store.rows = [];
              return { count: 0 };
            }
            return mocks.eventPageSectionDeleteMany(args);
          },
          createMany: async (args: {
            data: Array<{
              eventId: string;
              sectionKey: string;
              position: number;
              isVisible: boolean;
            }>;
          }) => {
            if (store) {
              store.rows = args.data.map((row) => ({
                sectionKey: row.sectionKey,
                position: row.position,
                isVisible: row.isVisible,
              }));
              return { count: args.data.length };
            }
            return mocks.eventPageSectionCreateMany(args);
          },
        },
      };
      return fn(tx);
    }
  );
}

describe('reorderEventPageSections / setEventPageSectionVisibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_user_1');
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt-1',
      slug: 'ata-2027',
      eventType: 'CONFERENCE',
      pageConfig: {
        sections: null,
        updatedAt: T0,
      },
      pageSections: [
        { sectionKey: 'hero', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: true },
        { sectionKey: 'sponsors', position: 2, isVisible: true },
      ],
    });
    mocks.eventUpdate.mockResolvedValue({ id: 'evt-1' });
    mocks.eventPageConfigFindUnique.mockResolvedValue({ updatedAt: T0 });
    mocks.eventPageConfigUpdateMany.mockResolvedValue({ count: 1 });
    mocks.eventPageConfigFindUniqueOrThrow.mockResolvedValue({
      id: 'cfg-1',
      eventId: 'evt-1',
      sections: [],
      heroHeadline: null,
      heroSubhead: null,
      heroCtaLabel: null,
      heroCtaHref: null,
      aboutBody: null,
      logoUrl: null,
      heroImageUrl: null,
      accentColor: null,
      createdAt: T0,
      updatedAt: T1,
    });
    mocks.eventPageConfigCreate.mockResolvedValue({
      id: 'cfg-1',
      eventId: 'evt-1',
      sections: [],
      updatedAt: T0,
    });
    installInteractiveTransaction();
  });

  it('persists a reordered key list as EventPageSection rows', async () => {
    const result = await reorderEventPageSections(
      'evt-1',
      [...FULL_ORDERED_KEYS],
      T0_ISO
    );

    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.transaction).toHaveBeenCalled();
    expect(mocks.eventPageSectionDeleteMany).toHaveBeenCalledWith({
      where: { eventId: 'evt-1' },
    });
    expect(mocks.eventPageSectionCreateMany).toHaveBeenCalled();
    const createArg = mocks.eventPageSectionCreateMany.mock.calls[0][0];
    expect(createArg.data[0]).toMatchObject({
      eventId: 'evt-1',
      sectionKey: 'sponsors',
      position: 0,
      isVisible: true,
    });
    expect(createArg.data[1]).toMatchObject({
      sectionKey: 'hero',
      position: 1,
    });
    // Dual-write: JSON update is in the same transaction as row replace.
    expect(mocks.eventPageConfigUpdateMany).toHaveBeenCalled();
    const updateArg = mocks.eventPageConfigUpdateMany.mock.calls[0][0];
    expect(updateArg.where).toMatchObject({
      eventId: 'evt-1',
      updatedAt: T0,
    });
    expect(updateArg.data.sections[0]).toMatchObject({
      key: 'sponsors',
      visible: true,
    });
    expect(result.sections[0].sectionKey).toBe('sponsors');
    expect(result.configUpdatedAt).toBe(T1_ISO);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/ata-2027');
  });

  it('persists visibility toggles and keeps other sections', async () => {
    const result = await setEventPageSectionVisibility(
      'evt-1',
      'speakers',
      false,
      T0_ISO
    );
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.eventPageSectionCreateMany).toHaveBeenCalled();
    const createArg = mocks.eventPageSectionCreateMany.mock.calls[0][0];
    const speakers = createArg.data.find(
      (row: { sectionKey: string }) => row.sectionKey === 'speakers'
    );
    expect(speakers).toMatchObject({ isVisible: false });
    expect(
      result.sections.find((r) => r.sectionKey === 'speakers')?.isVisible
    ).toBe(false);
    expect(mocks.eventPageConfigUpdateMany).toHaveBeenCalled();
  });

  it('commits Event sizzle fields in the same transaction as page config', async () => {
    await updateEventPageConfig('evt-1', {
      sections: DEFAULT_SECTION_ORDER.map((key) => ({
        key,
        visible: true,
      })),
      heroHeadline: null,
      heroSubhead: null,
      heroCtaLabel: null,
      heroCtaHref: null,
      aboutBody: null,
      logoUrl: null,
      heroImageUrl: null,
      accentColor: null,
      sizzleVideoUrl: '/events/ata-2027/sizzle.mp4',
      sizzlePosterUrl: '/events/ata-2027/sizzle.jpg',
      expectedUpdatedAt: T0_ISO,
    });

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: {
        sizzleVideoUrl: '/events/ata-2027/sizzle.mp4',
        sizzlePosterUrl: '/events/ata-2027/sizzle.jpg',
      },
    });
  });

  it('rejects backslash paths that browsers can resolve to an external host', async () => {
    await expect(
      updateEventPageConfig('evt-1', {
        sections: DEFAULT_SECTION_ORDER.map((key) => ({
          key,
          visible: true,
        })),
        heroHeadline: null,
        heroSubhead: null,
        heroCtaLabel: null,
        heroCtaHref: null,
        aboutBody: null,
        logoUrl: null,
        heroImageUrl: null,
        accentColor: null,
        sizzleVideoUrl: '/\\evil.example/sizzle.mp4',
        sizzlePosterUrl: null,
        expectedUpdatedAt: T0_ISO,
      })
    ).rejects.toThrow('Sizzle reel URL cannot contain backslashes.');

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it('rejects insecure absolute sizzle video URLs', async () => {
    await expect(
      updateEventPageConfig('evt-1', {
        sections: DEFAULT_SECTION_ORDER.map((key) => ({
          key,
          visible: true,
        })),
        heroHeadline: null,
        heroSubhead: null,
        heroCtaLabel: null,
        heroCtaHref: null,
        aboutBody: null,
        logoUrl: null,
        heroImageUrl: null,
        accentColor: null,
        sizzleVideoUrl: 'http://media.example.com/sizzle.mp4',
        sizzlePosterUrl: null,
        expectedUpdatedAt: T0_ISO,
      })
    ).rejects.toThrow('Sizzle reel URL must use HTTPS.');

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it('rejects unauthorized callers before any write', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('NEXT_REDIRECT'));

    await expect(
      reorderEventPageSections('evt-1', [...DEFAULT_SECTION_ORDER], T0_ISO)
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();

    await expect(
      setEventPageSectionVisibility('evt-1', 'hero', false, T0_ISO)
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects when the event id is unknown (no access / not found)', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    await expect(
      reorderEventPageSections('missing', [...DEFAULT_SECTION_ORDER], T0_ISO)
    ).rejects.toThrow('Event not found');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects forged reorder payloads (unknown key, incomplete set, duplicates)', async () => {
    await expect(
      reorderEventPageSections('evt-1', ['hero', 'not-real'], T0_ISO)
    ).rejects.toThrow(
      'orderedKeys must list every known public-page section key exactly once.'
    );

    await expect(
      reorderEventPageSections(
        'evt-1',
        ['hero', 'hero', ...DEFAULT_SECTION_ORDER.slice(2)],
        T0_ISO
      )
    ).rejects.toThrow(
      'orderedKeys must list every known public-page section key exactly once.'
    );

    await expect(
      reorderEventPageSections('evt-1', [], T0_ISO)
    ).rejects.toThrow('orderedKeys is required.');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects unknown section keys on visibility toggle', async () => {
    await expect(
      setEventPageSectionVisibility('evt-1', 'legacy-widget', true, T0_ISO)
    ).rejects.toThrow('Unknown public-page section key.');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('surfaces a conflict when expectedUpdatedAt no longer matches (does not write)', async () => {
    // Pre-check on the event load fails before the transaction.
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt-1',
      slug: 'ata-2027',
      eventType: 'CONFERENCE',
      pageConfig: { sections: null, updatedAt: T1 },
      pageSections: DEFAULT_ROWS,
    });

    await expect(
      reorderEventPageSections('evt-1', [...FULL_ORDERED_KEYS], T0_ISO)
    ).rejects.toThrow(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.eventPageSectionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.eventPageSectionCreateMany).not.toHaveBeenCalled();
  });

  it('surfaces a conflict when updateMany guard returns count 0 (in-tx race)', async () => {
    mocks.eventPageConfigUpdateMany.mockResolvedValue({ count: 0 });

    await expect(
      setEventPageSectionVisibility('evt-1', 'hero', false, T0_ISO)
    ).rejects.toThrow(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
    // Rows may have been written inside the failed tx mock; real Prisma rolls
    // the whole interactive transaction back. Assert the conflict is raised.
    expect(mocks.eventPageConfigUpdateMany).toHaveBeenCalled();
  });

  it('does not let an older full-form save clobber a newer reorder (stores stay aligned)', async () => {
    // Concrete failure from review: save starts with order A (hero first);
    // organizer reorders to B (sponsors first); in-flight save must NOT
    // rewrite rows to A while JSON says B.
    const store = {
      configUpdatedAt: T0 as Date | null,
      configSections: DEFAULT_SECTION_ORDER.map((key) => ({
        key,
        visible: true,
      })) as Array<{ key: string; visible: boolean }> | null,
      rows: [...DEFAULT_ROWS],
    };

    // Event findUnique for reorder / save sees the store's current revision.
    mocks.eventFindUnique.mockImplementation(async () => ({
      id: 'evt-1',
      slug: 'ata-2027',
      eventType: 'CONFERENCE',
      pageConfig: {
        sections: store.configSections,
        updatedAt: store.configUpdatedAt,
      },
      pageSections: store.rows,
    }));

    installInteractiveTransaction({ store });

    const expectedAtSaveStart = T0_ISO;

    // 1. Reorder wins first with a matching token (B order: sponsors first).
    const reorderResult = await reorderEventPageSections(
      'evt-1',
      [...FULL_ORDERED_KEYS],
      expectedAtSaveStart
    );
    expect(reorderResult.sections[0].sectionKey).toBe('sponsors');
    expect(store.rows[0]?.sectionKey).toBe('sponsors');
    expect(
      (store.configSections as Array<{ key: string }>)[0]?.key
    ).toBe('sponsors');
    // Both stores agree after reorder.
    expect(store.rows.map((r) => r.sectionKey)).toEqual(
      (store.configSections as Array<{ key: string }>).map((s) => s.key)
    );
    const afterReorderUpdatedAt = store.configUpdatedAt;
    expect(afterReorderUpdatedAt?.getTime()).toBeGreaterThan(T0.getTime());

    // 2. Older full-form save still holds the pre-reorder token + order A.
    // Without the guard this would dual-write hero-first rows while a
    // concurrent path could leave JSON at sponsors-first (or vice versa).
    await expect(
      updateEventPageConfig('evt-1', {
        sections: DEFAULT_SECTION_ORDER.map((key) => ({
          key,
          visible: true,
        })),
        heroHeadline: 'Stale save',
        heroSubhead: null,
        heroCtaLabel: null,
        heroCtaHref: null,
        aboutBody: null,
        logoUrl: null,
        heroImageUrl: null,
        accentColor: null,
        expectedUpdatedAt: expectedAtSaveStart,
      })
    ).rejects.toThrow(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);

    // Reorder is preserved; rows and JSON still agree on B.
    expect(store.rows[0]?.sectionKey).toBe('sponsors');
    expect(
      (store.configSections as Array<{ key: string }>)[0]?.key
    ).toBe('sponsors');
    expect(store.rows.map((r) => r.sectionKey)).toEqual(
      (store.configSections as Array<{ key: string }>).map((s) => s.key)
    );
    expect(store.configUpdatedAt?.getTime()).toBe(
      afterReorderUpdatedAt?.getTime()
    );

    // A test that would still pass with the guard removed is not a test:
    // removing the expectedUpdatedAt check (or always returning count:1)
    // would let the stale save overwrite sponsors-first with hero-first.
    // The assertions above fail in that case.
  });
});
