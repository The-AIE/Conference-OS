/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventTestimonialFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    eventTestimonial: { findMany: mocks.eventTestimonialFindMany },
  },
}));

import {
  filterApprovedTestimonials,
  loadCrossEventHighlightedTestimonials,
  loadEventApprovedTestimonials,
  selectCrossEventSocialProof,
  sortTestimonialsForDisplay,
} from '../../src/lib/testimonials';

const CONSENTED_AT = new Date('2026-01-01T00:00:00.000Z');

function row(
  overrides: Partial<{
    id: string;
    eventId: string;
    status: string;
    isHighlighted: boolean;
    rating: number | null;
    consentedAt: Date | null;
  }> = {}
) {
  return {
    id: overrides.id ?? 't1',
    eventId: overrides.eventId ?? 'e1',
    status: overrides.status ?? 'APPROVED',
    isHighlighted: overrides.isHighlighted ?? false,
    rating: overrides.rating ?? 5,
    consentedAt:
      overrides.consentedAt === undefined
        ? CONSENTED_AT
        : overrides.consentedAt,
  };
}

function databaseRow(
  id: string,
  overrides: Partial<{
    eventId: string;
    status: string;
    isHighlighted: boolean;
    rating: number | null;
    consentedAt: Date | null;
    event: { name: string; slug: string; reviewIcon: string | null } | null;
  }> = {}
) {
  return {
    ...row({ id, ...overrides }),
    authorName: `Author ${id}`,
    authorRole: 'Attendee',
    authorTitle: 'Engineer',
    avatarUrl: `https://cdn.example.com/${id}.jpg`,
    quote: `Quote ${id}`,
    mediaUrl: `https://cdn.example.com/${id}.mp4`,
    mediaType: 'video',
    createdAt: new Date('2026-01-02T00:00:00.000Z'),
    event: overrides.event,
  };
}

function filesUnder(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

describe('testimonials helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventTestimonialFindMany.mockResolvedValue([]);
  });

  it('filters to APPROVED only (and optional highlighted)', () => {
    const items = [
      row({ id: 'a', status: 'APPROVED', isHighlighted: true }),
      row({ id: 'b', status: 'PENDING', isHighlighted: true }),
      row({ id: 'c', status: 'REJECTED' }),
      row({ id: 'd', status: 'APPROVED', isHighlighted: false }),
      row({
        id: 'no-consent',
        status: 'APPROVED',
        isHighlighted: true,
        rating: 5,
        consentedAt: null,
      }),
    ];
    expect(filterApprovedTestimonials(items).map((t) => t.id)).toEqual([
      'a',
      'd',
    ]);
    expect(
      filterApprovedTestimonials(items, { highlightedOnly: true }).map(
        (t) => t.id
      )
    ).toEqual(['a']);
  });

  it('sorts highlighted first, then higher rating, then id', () => {
    const items = [
      row({ id: 'z', isHighlighted: false, rating: 5 }),
      row({ id: 'm', isHighlighted: true, rating: 3 }),
      row({ id: 'a', isHighlighted: true, rating: 5 }),
      row({ id: 'b', isHighlighted: true, rating: 5 }),
    ];
    expect(sortTestimonialsForDisplay(items).map((t) => t.id)).toEqual([
      'a',
      'b',
      'm',
      'z',
    ]);
  });

  it('selects cross-event highlighted social proof with exclude + limit', () => {
    const items = [
      row({ id: '1', eventId: 'current', isHighlighted: true, rating: 5 }),
      row({ id: '2', eventId: 'other', isHighlighted: true, rating: 4 }),
      row({ id: '3', eventId: 'other2', isHighlighted: true, rating: 5 }),
      row({ id: '4', eventId: 'other3', isHighlighted: false, rating: 5 }),
      row({
        id: '5',
        eventId: 'other4',
        status: 'PENDING',
        isHighlighted: true,
        rating: 5,
      }),
      row({
        id: '0-no-consent',
        eventId: 'other5',
        status: 'APPROVED',
        isHighlighted: true,
        rating: 5,
        consentedAt: null,
      }),
    ];
    const selected = selectCrossEventSocialProof(items, {
      excludeEventId: 'current',
      limit: 2,
    });
    expect(selected.map((t) => t.id)).toEqual(['3', '2']);
    expect(selected.every((t) => t.eventId !== 'current')).toBe(true);
  });

  it('keeps a null-consent event testimonial out even if the database returns it first', async () => {
    mocks.eventTestimonialFindMany.mockResolvedValue([
      databaseRow('0-no-consent', {
        isHighlighted: true,
        rating: 5,
        consentedAt: null,
      }),
      databaseRow('consented', { isHighlighted: false, rating: 4 }),
    ]);

    await expect(
      loadEventApprovedTestimonials('event-1', { limit: 4 })
    ).resolves.toEqual([
      expect.objectContaining({ id: 'consented', authorName: 'Author consented' }),
    ]);
    expect(mocks.eventTestimonialFindMany).toHaveBeenCalledWith({
      where: {
        eventId: 'event-1',
        status: 'APPROVED',
        consentedAt: { not: null },
      },
      orderBy: [
        { isHighlighted: 'desc' },
        { rating: 'desc' },
        { createdAt: 'desc' },
      ],
      take: 4,
    });
    expect(
      mocks.eventTestimonialFindMany.mock.calls[0]?.[0]
    ).not.toHaveProperty('select.consentedAt');
  });

  it('keeps a null-consent cross-event testimonial out and preserves its query scope', async () => {
    mocks.eventTestimonialFindMany.mockResolvedValue([
      databaseRow('0-no-consent', {
        eventId: 'other-0',
        isHighlighted: true,
        rating: 5,
        consentedAt: null,
        event: { name: 'Other 0', slug: 'other-0', reviewIcon: null },
      }),
      databaseRow('consented', {
        eventId: 'other-1',
        isHighlighted: true,
        rating: 4,
        event: { name: 'Other 1', slug: 'other-1', reviewIcon: 'star' },
      }),
    ]);

    const cards = await loadCrossEventHighlightedTestimonials({
      excludeEventId: 'current',
      limit: 3,
    });

    expect(cards).toEqual([
      expect.objectContaining({
        id: 'consented',
        eventName: 'Other 1',
        eventSlug: 'other-1',
      }),
    ]);
    expect(cards[0]).not.toHaveProperty('consentedAt');
    expect(mocks.eventTestimonialFindMany).toHaveBeenCalledWith({
      where: {
        status: 'APPROVED',
        isHighlighted: true,
        event: { ...publicEventListingWhere() },
        consentedAt: { not: null },
        eventId: { not: 'current' },
      },
      include: {
        event: {
          select: { name: true, slug: true, reviewIcon: true },
        },
      },
      orderBy: [{ rating: 'desc' }, { createdAt: 'desc' }],
      take: 6,
    });
  });

  it('keeps every direct EventTestimonial public read in the consent-gated loader', () => {
    const repoRoot = process.cwd();
    const sourceFiles = filesUnder(join(repoRoot, 'src')).filter(
      (path) =>
        /\.(?:ts|tsx)$/.test(path) &&
        !relative(repoRoot, path).startsWith('src/generated/')
    );
    const queryFiles = sourceFiles
      .filter((path) =>
        /prisma\.eventTestimonial\.findMany\s*\(/.test(
          readFileSync(path, 'utf8')
        )
      )
      .map((path) => relative(repoRoot, path))
      .sort();

    expect(queryFiles).toEqual([
      'src/app/(admin)/organizer/events/[slug]/settings/page.tsx',
      'src/app/(admin)/organizer/reviews/page.tsx',
      'src/lib/homepage-testimonials.ts',
      'src/lib/testimonials.ts',
    ]);

    const publicLoaderSource = readFileSync(
      join(repoRoot, 'src/lib/testimonials.ts'),
      'utf8'
    );
    expect(
      publicLoaderSource.match(/prisma\.eventTestimonial\.findMany\s*\(/g)
    ).toHaveLength(2);
    expect(
      publicLoaderSource.match(/consentedAt:\s*\{\s*not:\s*null\s*\}/g)
    ).toHaveLength(2);

    const homepageLoaderSource = readFileSync(
      join(repoRoot, 'src/lib/homepage-testimonials.ts'),
      'utf8'
    );
    expect(
      homepageLoaderSource.match(/prisma\.eventTestimonial\.findMany\s*\(/g)
    ).toHaveLength(1);
    expect(
      homepageLoaderSource.match(/consentedAt:\s*\{\s*not:\s*null\s*\}/g)
    ).toHaveLength(1);
  });
});
