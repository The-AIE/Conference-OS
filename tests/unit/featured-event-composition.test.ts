/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';

import {
  resolveComposedHeroCta,
  shouldRenderComposedFeaturedEvent,
  type FeaturedEventCompositionInput,
} from '@/lib/featured-event-composition';

const BASE: FeaturedEventCompositionInput = Object.freeze({
  adopted: true,
  featuredEventId: 'event-1',
  eventId: 'event-1',
  demoRole: null,
});

describe('shouldRenderComposedFeaturedEvent (#1973)', () => {
  it('composes the featured event of an adopted registry', () => {
    expect(shouldRenderComposedFeaturedEvent(BASE)).toBe(true);
  });

  it('never composes when the registry is the zero-row default', () => {
    expect(shouldRenderComposedFeaturedEvent({ ...BASE, adopted: false })).toBe(false);
  });

  it('never composes a non-featured event', () => {
    expect(
      shouldRenderComposedFeaturedEvent({ ...BASE, eventId: 'event-2' }),
    ).toBe(false);
  });

  it('never composes when no event is featured', () => {
    expect(
      shouldRenderComposedFeaturedEvent({ ...BASE, featuredEventId: null }),
    ).toBe(false);
  });

  it('never composes a demo-role projection', () => {
    expect(
      shouldRenderComposedFeaturedEvent({ ...BASE, demoRole: 'attendee' }),
    ).toBe(false);
  });

  it('mutation: every gate is load-bearing (no single gate is redundant)', () => {
    const gates: Array<[string, Partial<FeaturedEventCompositionInput>]> = [
      ['adopted', { adopted: false }],
      ['featured match', { featuredEventId: 'event-9' }],
      ['demo', { demoRole: 'sponsor' }],
    ];
    for (const [name, override] of gates) {
      expect(
        shouldRenderComposedFeaturedEvent({ ...BASE, ...override }),
        `gate "${name}" must be able to refuse on its own`,
      ).toBe(false);
    }
  });
});

describe('resolveComposedHeroCta (#1973)', () => {
  const PRE_SALE = {
    allowCustomFallback: true,
    heroCtaLabel: 'Get the announcements',
    heroCtaHref: '/events/example-conf-2027/save-the-date',
  };

  it('prefers registration whenever the standard hero gate shows it', () => {
    expect(
      resolveComposedHeroCta({
        showRegister: true,
        ticketCta: { kind: 'native', href: '/events/example-conf-2027/register' },
        ...PRE_SALE,
      }),
    ).toEqual({ href: '/events/example-conf-2027/register', external: false });
    expect(
      resolveComposedHeroCta({
        showRegister: true,
        ticketCta: { kind: 'external', href: 'https://tickets.example/example-conf' },
        ...PRE_SALE,
      }),
    ).toEqual({ href: 'https://tickets.example/example-conf', external: true });
  });

  it("falls back to the owner's pre-sale CTA while registration is hidden", () => {
    expect(
      resolveComposedHeroCta({
        showRegister: false,
        ticketCta: { kind: 'hidden' },
        ...PRE_SALE,
      }),
    ).toEqual({
      href: '/events/example-conf-2027/save-the-date',
      external: false,
      label: 'Get the announcements',
    });
    expect(
      resolveComposedHeroCta({
        showRegister: false,
        allowCustomFallback: true,
        ticketCta: { kind: 'hidden' },
        heroCtaLabel: 'Join the list',
        heroCtaHref: 'https://list.example/example-conf',
      }),
    ).toEqual({ href: 'https://list.example/example-conf', external: true, label: 'Join the list' });
  });

  it('returns no button without a registration destination or a complete CTA', () => {
    for (const pageCta of [
      { heroCtaLabel: null, heroCtaHref: null },
      { heroCtaLabel: 'Get the announcements', heroCtaHref: '  ' },
      { heroCtaLabel: '   ', heroCtaHref: '/events/example-conf-2027/save-the-date' },
      { heroCtaLabel: undefined, heroCtaHref: undefined },
    ]) {
      expect(
        resolveComposedHeroCta({ showRegister: false, allowCustomFallback: true, ticketCta: { kind: 'hidden' }, ...pageCta }),
      ).toBeNull();
    }
    for (const kind of ['native', 'external'] as const) expect(resolveComposedHeroCta({ showRegister: false, ticketCta: { kind, href: '/register' }, ...PRE_SALE })).toBeNull();
    expect(
      resolveComposedHeroCta({
        showRegister: false,
        allowCustomFallback: true,
        ticketCta: { kind: 'native', href: '/events/example-conf-2027/register' },
        heroCtaLabel: null,
        heroCtaHref: null,
      }),
    ).toBeNull();
  });
});
