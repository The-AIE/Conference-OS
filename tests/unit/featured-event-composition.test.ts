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
    heroCtaLabel: 'Get the announcements',
    heroCtaHref: '/events/example-conf-2027/save-the-date',
  };

  it('prefers registration whenever the standard hero gate shows it', () => {
    expect(
      resolveComposedHeroCta({
        showRegister: true,
        ticketCta: { kind: 'native', href: '/events/example-conf-2027/register' },
        eventSlug: 'example-conf-2027',
        ...PRE_SALE,
      }),
    ).toEqual({ href: '/events/example-conf-2027/register', external: false });
    expect(
      resolveComposedHeroCta({
        showRegister: true,
        ticketCta: { kind: 'external', href: 'https://tickets.example/example-conf' },
        eventSlug: 'example-conf-2027',
        ...PRE_SALE,
      }),
    ).toEqual({ href: 'https://tickets.example/example-conf', external: true });
  });

  it("falls back to the owner's pre-sale CTA while registration is hidden", () => {
    expect(
      resolveComposedHeroCta({
        showRegister: false,
        ticketCta: { kind: 'hidden' },
        eventSlug: 'example-conf-2027',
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
        ticketCta: { kind: 'hidden' },
        heroCtaLabel: 'Join the list',
        heroCtaHref: 'https://list.example/example-conf',
        eventSlug: 'example-conf-2027',
      }),
    ).toEqual({ href: 'https://list.example/example-conf', external: true, label: 'Join the list' });
  });

  it.each([
    ["/events/example-conf-2027//register", "/events/example-conf-2027//register", null],
    ["/events//example-conf-2027/register", "/events//example-conf-2027/register", null],
    ["/events/example-conf-2027/tickets/", "/events/example-conf-2027/tickets/", null],
    ["/events/example-conf-2027/ticket/", "/events/example-conf-2027/ticket/", null],
    ["/tickets/", "/tickets/", null],
    ["/ticket/", "/ticket/", null],
    ["https://events.example.org/events/example-conf-2027//register", "https://events.example.org/events/example-conf-2027//register", null],
    ["https://events.example.org:8443/events//example-conf-2027/tickets/", "https://events.example.org:8443/events//example-conf-2027/tickets/", null],
    ["https://tickets.example.org/events/example-conf-2027//register", "https://tickets.example.org/events/example-conf-2027//register", "https://tickets.example.org/events/example-conf-2027//register"],
    ["/waitlist", "/waitlist", "/waitlist"],
    ["/events/other/register", "/events/other/register", "/events/other/register"],
    ["/events/other/tickets/", "/events/other/tickets/", "/events/other/tickets/"],
    ["https://events.example.org/events/other/register", "https://events.example.org/events/other/register", "https://events.example.org/events/other/register"],
    ["https://custom.example.org/events/other/tickets/", "https://custom.example.org/events/other/tickets/", "https://custom.example.org/events/other/tickets/"],
    ['canonical native event route', '/events/example-conf-2027/register', null],
    ['canonical native event subpath', '/events/example-conf-2027/register/confirm', null],
    ['legacy native tickets route', '/events/example-conf-2027/tickets', null],
    ['legacy native ticket route', '/events/example-conf-2027/ticket', null],
    ['custom-domain legacy tickets route', '/tickets', null],
    ['custom-domain root route', '/register', null],
    ['custom-domain root query', '/register?source=hero', null],
    ['custom-domain root fragment', '/register#tickets', null],
    ['custom-domain root subpath', '/register/confirm', null],
    ['encoded native event route', '/events/example-conf-2027/%72egister', null],
    ['encoded native event subpath', '/events/example-conf-2027/register%2fconfirm', null],
    ['encoded custom-domain root route', 'https://events.example.org/%72egister', null],
    ['malformed native encoding', '/events/example-conf-2027/register%E0%A4%A', null],
    [
      'same-site absolute native event route',
      'https://events.example.org/events/example-conf-2027/register',
      null,
    ],
    [
      'same-site absolute legacy tickets route',
      'https://events.example.org/events/example-conf-2027/tickets',
      null,
    ],
    [
      'same-site registration route with a non-default port',
      'https://events.example.org:8443/register',
      null,
    ],
    [
      'external provider with native event pathname',
      'https://tickets.example.org/events/example-conf-2027/register',
      'https://tickets.example.org/events/example-conf-2027/register',
    ],
    [
      'external provider with legacy tickets pathname',
      'https://tickets.example.org/events/example-conf-2027/tickets',
      'https://tickets.example.org/events/example-conf-2027/tickets',
    ],
    [
      'external provider root route',
      'https://tickets.example.org/register',
      'https://tickets.example.org/register',
    ],
    [
      'external provider encoded root route',
      'https://tickets.example.org/%72egister',
      'https://tickets.example.org/%72egister',
    ],
    [
      'external provider malformed encoding',
      'https://tickets.example.org/register%E0%A4%A',
      'https://tickets.example.org/register%E0%A4%A',
    ],
  ])('suppresses only native registration fallback: %s', (_case, heroCtaHref, expectedHref) => {
    const result = resolveComposedHeroCta({
      showRegister: false,
      ticketCta: { kind: 'hidden' },
      heroCtaLabel: 'Saved action',
      heroCtaHref,
      eventSlug: 'example-conf-2027',
      nativeOrigins: ['https://events.example.org/', 'https://custom.example.org/'],
    });
    expect(result?.href ?? null).toBe(expectedHref);
    if (expectedHref) expect(result?.label).toBe('Saved action');
  });

  it('returns no button without a registration destination or a complete CTA', () => {
    for (const pageCta of [
      { heroCtaLabel: null, heroCtaHref: null },
      { heroCtaLabel: 'Get the announcements', heroCtaHref: '  ' },
      { heroCtaLabel: '   ', heroCtaHref: '/events/example-conf-2027/save-the-date' },
      { heroCtaLabel: undefined, heroCtaHref: undefined },
    ]) {
      expect(
        resolveComposedHeroCta({
          showRegister: false,
          ticketCta: { kind: 'hidden' },
          eventSlug: 'example-conf-2027',
          ...pageCta,
        }),
      ).toBeNull();
    }
    // A sold-out native event (gate says no) still falls through to the pre-sale CTA only if set.
    expect(
      resolveComposedHeroCta({
        showRegister: false,
        ticketCta: { kind: 'native', href: '/events/example-conf-2027/register' },
        eventSlug: 'example-conf-2027',
        heroCtaLabel: null,
        heroCtaHref: null,
      }),
    ).toBeNull();
  });
});
