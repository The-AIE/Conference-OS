/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { HomepageSection } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CampaignHomepageAnchorPhase } from '@/lib/campaign-phase';
import type { HomepageSectionVisibilityOverlay } from '@/lib/homepage-sections';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    homepageSection: { findMany: mocks.findMany },
  },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn }),
}));

import {
  applyHomepageSectionVisibility,
  DEFAULT_SECTION_ORDER,
  loadHomepageSectionSnapshot,
  loadHomepageSections,
} from '@/lib/homepage-sections';

type Expect<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2)
    ? true
    : false;

// `npm run typecheck:ci` fails if Prisma ever exposes the legacy enum-backed
// column as the application's `type` field again.
type HomepageSectionTypeRemainsString = Expect<
  Equal<HomepageSection['type'], string>
>;
const homepageSectionTypeRemainsString: HomepageSectionTypeRemainsString = true;
type CampaignPhaseFitsVisibilityOverlay = Expect<
  CampaignHomepageAnchorPhase extends HomepageSectionVisibilityOverlay
    ? true
    : false
>;
const campaignPhaseFitsVisibilityOverlay: CampaignPhaseFitsVisibilityOverlay = true;

function storedRow(
  key: string,
  type: string,
  orderIndex: number,
  isVisible = true,
  config: unknown = null,
) {
  return { key, type, orderIndex, isVisible, config };
}

describe('homepage section registry snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps an app-known value outside the frozen database enum readable', async () => {
    mocks.findMany.mockResolvedValue([storedRow('news', 'NEWS', 0)]);

    await expect(loadHomepageSections('org-1')).resolves.toEqual([
      expect.objectContaining({ key: 'news', type: 'NEWS', isDefault: false }),
    ]);
    expect(homepageSectionTypeRemainsString).toBe(true);
    expect(campaignPhaseFitsVisibilityOverlay).toBe(true);
  });

  it('retains recognized hidden rows in one immutable snapshot for later overlays', async () => {
    mocks.findMany.mockResolvedValue([
      storedRow('hero', 'HERO', 0),
      storedRow('news', 'NEWS', 1, false),
    ]);

    const snapshot = await loadHomepageSectionSnapshot('org-1');

    expect(snapshot).toMatchObject({
      status: 'adopted',
      invalidRowCount: 0,
      sections: [
        { key: 'hero', isVisible: true },
        { key: 'news', isVisible: false },
      ],
    });
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1' },
      orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
      take: 100,
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.sections)).toBe(true);
    expect(snapshot.sections.every(Object.isFrozen)).toBe(true);
  });

  it('re-enables an existing hidden row without changing registry order or querying again', async () => {
    mocks.findMany.mockResolvedValue([
      storedRow('hero', 'HERO', 0),
      storedRow('news', 'NEWS', 1, false),
      storedRow('contact', 'CONTACT', 2),
    ]);
    const snapshot = await loadHomepageSectionSnapshot('org-1');

    const baseline = applyHomepageSectionVisibility(snapshot);
    const campaignPlan = applyHomepageSectionVisibility(snapshot, {
      showKeys: ['news'],
      hideKeys: [],
    });

    expect(baseline.map(({ key }) => key)).toEqual(['hero', 'contact']);
    expect(campaignPlan.map(({ key }) => key)).toEqual([
      'hero',
      'news',
      'contact',
    ]);
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
  });

  it('lets hide win when a stored key appears in both lists', async () => {
    mocks.findMany.mockResolvedValue([
      storedRow('news', 'NEWS', 0, false),
      storedRow('contact', 'CONTACT', 1),
    ]);
    const snapshot = await loadHomepageSectionSnapshot('org-1');

    const plan = applyHomepageSectionVisibility(snapshot, {
      showKeys: ['news', 'contact'],
      hideKeys: ['news', 'contact'],
    });

    expect(plan).toEqual([]);
  });

  it('ignores missing keys instead of creating a section', async () => {
    mocks.findMany.mockResolvedValue([storedRow('hero', 'HERO', 0)]);
    const snapshot = await loadHomepageSectionSnapshot('org-1');

    const plan = applyHomepageSectionVisibility(snapshot, {
      showKeys: ['missing', 'default:COMMITMENT'],
      hideKeys: ['also-missing'],
    });

    expect(plan.map(({ key }) => key)).toEqual(['hero']);
  });

  it('keeps unrecognized rows invalid and unable to be shown by key', async () => {
    mocks.findMany.mockResolvedValue([
      storedRow('future-visible', 'FUTURE_BLOCK', 0),
      storedRow('future-hidden', 'FUTURE_BLOCK', 1, false),
    ]);

    const snapshot = await loadHomepageSectionSnapshot('org-1');
    const plan = applyHomepageSectionVisibility(snapshot, {
      showKeys: ['future-visible', 'future-hidden'],
      hideKeys: [],
    });

    expect(snapshot).toMatchObject({
      status: 'adopted',
      sections: [],
      invalidRowCount: 2,
    });
    expect(plan).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(
      'skipped unrecognised homepage section types',
      { organizationId: 'org-1', unrecognised: 2 },
    );
  });

  it('keeps a recognized row with invalid config adopted and safely empty', async () => {
    mocks.findMany.mockResolvedValue([
      storedRow('hero', 'HERO', 0, true, ['not', 'an', 'object']),
    ]);

    const snapshot = await loadHomepageSectionSnapshot('org-1');
    const plan = applyHomepageSectionVisibility(snapshot);

    expect(snapshot.status).toBe('adopted');
    expect(snapshot.invalidRowCount).toBe(0);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.config).toEqual({});
    expect(Object.getPrototypeOf(plan[0]?.config)).toBeNull();
  });

  it('allows hide, but not show, to change an unadopted synthetic default plan', async () => {
    mocks.findMany.mockResolvedValue([]);
    const snapshot = await loadHomepageSectionSnapshot('org-1');

    const plan = applyHomepageSectionVisibility(snapshot, {
      showKeys: ['default:COMMITMENT', 'missing'],
      hideKeys: ['default:NEWS'],
    });

    expect(snapshot.status).toBe('unadopted');
    expect(plan.map(({ type }) => type)).toEqual(
      DEFAULT_SECTION_ORDER.filter((type) => type !== 'NEWS'),
    );
    expect(plan.some(({ key }) => key === 'default:COMMITMENT')).toBe(false);
  });

  it('keeps an adopted registry empty instead of restoring defaults', async () => {
    mocks.findMany.mockResolvedValue([
      storedRow('news', 'NEWS', 0, false),
    ]);
    const snapshot = await loadHomepageSectionSnapshot('org-1');

    expect(snapshot.status).toBe('adopted');
    expect(applyHomepageSectionVisibility(snapshot)).toEqual([]);
    await expect(loadHomepageSections('org-1')).resolves.toEqual([]);
  });

  it('preserves query-failure fallback separately and does not apply an overlay to it', async () => {
    mocks.findMany.mockRejectedValue(Object.assign(new Error('offline'), { code: 'P1001' }));

    const snapshot = await loadHomepageSectionSnapshot('org-1');
    const plan = applyHomepageSectionVisibility(snapshot, {
      showKeys: ['default:COMMITMENT'],
      hideKeys: ['default:NEWS'],
    });

    expect(snapshot.status).toBe('query-failure');
    expect(plan.map(({ type }) => type)).toEqual(DEFAULT_SECTION_ORDER);
    expect(mocks.warn).toHaveBeenCalledWith(
      'homepage section load failed, using default order',
      { code: 'P1001' },
    );
  });

  it('returns a new deeply immutable plan without mutating cached snapshot rows', async () => {
    const config = {
      heading: 'Original',
      nested: { label: 'Nested' },
      items: [{ value: 'One' }],
    };
    mocks.findMany.mockResolvedValue([
      storedRow('hero', 'HERO', 0, true, config),
    ]);
    const snapshot = await loadHomepageSectionSnapshot('org-1');

    const first = applyHomepageSectionVisibility(snapshot);
    const second = applyHomepageSectionVisibility(snapshot);

    expect(first).not.toBe(snapshot.sections);
    expect(first).not.toBe(second);
    expect(first[0]).not.toBe(snapshot.sections[0]);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
    expect(Object.isFrozen(first[0]?.config)).toBe(true);
    expect(Object.isFrozen(first[0]?.config.nested)).toBe(true);
    expect(Object.isFrozen(first[0]?.config.items)).toBe(true);
    expect(Object.isFrozen(config)).toBe(false);
    expect(config.nested.label).toBe('Nested');
  });

  it('uses defaults without querying when no organization is resolved', async () => {
    const snapshot = await loadHomepageSectionSnapshot(null);

    expect(snapshot.status).toBe('unadopted');
    expect(snapshot.sections.map(({ type }) => type)).toEqual(DEFAULT_SECTION_ORDER);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});
