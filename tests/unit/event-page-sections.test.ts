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

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  eventPageSectionDeleteMany: vi.fn(),
  eventPageSectionCreateMany: vi.fn(),
  eventPageConfigUpsert: vi.fn(),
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
      upsert: mocks.eventPageConfigUpsert,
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
} from '@/app/(admin)/organizer/events/[slug]/settings/actions';

describe('reorderEventPageSections / setEventPageSectionVisibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_user_1');
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt-1',
      slug: 'ata-2027',
      eventType: 'CONFERENCE',
      pageConfig: { sections: null },
      pageSections: [
        { sectionKey: 'hero', position: 0, isVisible: true },
        { sectionKey: 'speakers', position: 1, isVisible: true },
        { sectionKey: 'sponsors', position: 2, isVisible: true },
      ],
    });
    mocks.transaction.mockImplementation(async (ops: unknown[]) => ops);
    mocks.eventPageConfigUpsert.mockResolvedValue({});
  });

  it('persists a reordered key list as EventPageSection rows', async () => {
    // Full known-key list required by the action.
    const orderedKeys = [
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
    ];

    const result = await reorderEventPageSections('evt-1', orderedKeys);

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
    expect(result[0].sectionKey).toBe('sponsors');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/ata-2027');
  });

  it('persists visibility toggles and keeps other sections', async () => {
    const result = await setEventPageSectionVisibility(
      'evt-1',
      'speakers',
      false
    );
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.eventPageSectionCreateMany).toHaveBeenCalled();
    const createArg = mocks.eventPageSectionCreateMany.mock.calls[0][0];
    const speakers = createArg.data.find(
      (row: { sectionKey: string }) => row.sectionKey === 'speakers'
    );
    expect(speakers).toMatchObject({ isVisible: false });
    expect(result.find((r) => r.sectionKey === 'speakers')?.isVisible).toBe(
      false
    );
  });

  it('rejects unauthorized callers before any write', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('NEXT_REDIRECT'));

    await expect(
      reorderEventPageSections('evt-1', [...DEFAULT_SECTION_ORDER])
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();

    await expect(
      setEventPageSectionVisibility('evt-1', 'hero', false)
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects when the event id is unknown (no access / not found)', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    await expect(
      reorderEventPageSections('missing', [...DEFAULT_SECTION_ORDER])
    ).rejects.toThrow('Event not found');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects forged reorder payloads (unknown key, incomplete set, duplicates)', async () => {
    await expect(
      reorderEventPageSections('evt-1', ['hero', 'not-real'])
    ).rejects.toThrow(
      'orderedKeys must list every known public-page section key exactly once.'
    );

    await expect(
      reorderEventPageSections('evt-1', ['hero', 'hero', ...DEFAULT_SECTION_ORDER.slice(2)])
    ).rejects.toThrow(
      'orderedKeys must list every known public-page section key exactly once.'
    );

    await expect(reorderEventPageSections('evt-1', [])).rejects.toThrow(
      'orderedKeys is required.'
    );
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('rejects unknown section keys on visibility toggle', async () => {
    await expect(
      setEventPageSectionVisibility('evt-1', 'legacy-widget', true)
    ).rejects.toThrow('Unknown public-page section key.');
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
