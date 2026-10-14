/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  buildHeroMetaChips,
  formatEventFormatLabel,
  shouldShowHeroGetTicketsCta,
  shouldShowHeroSubmitTalkCta,
} from '@/lib/event-hero-ctas';
import { resolveEventPageConfig } from '@/lib/event-page-config';
import { CompanyMarquee } from '@/components/company-marquee';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { annotatePublicTicketsWithLadders } from '@/lib/public-tickets';

/**
 * Mirrors exactly what src/app/(public)/events/[eventSlug]/page.tsx now does
 * to compute `hasTicketTypes` for the hero CTA: annotate the event's raw
 * ticket-type rows with ladder/inventory status and require at least one
 * `purchasable` row — the same signal /register's
 * `getRegistrationAvailability` gates on, instead of a raw `_count`.
 */
function heroHasPurchasableTicketTypes(
  ticketTypes: Array<{
    id: string;
    quantity: number;
    isComped: boolean;
    isScholarship: boolean;
    saleStartsAt?: Date | null;
    saleEndsAt?: Date | null;
  }>,
  inventory: Map<string, { occupied: number; remaining: number }>,
  now: Date
): boolean {
  return annotatePublicTicketsWithLadders(ticketTypes, inventory, now).some(
    (t) => t.purchasable
  );
}

describe('shouldShowHeroGetTicketsCta (#322)', () => {
  it('hides when ticket CTA is closed/hidden', () => {
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'hidden',
        hasTicketTypes: true,
        customHeroCta: false,
      })
    ).toBe(false);
  });

  it('hides native CTA when no ticket types exist', () => {
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'native',
        hasTicketTypes: false,
        customHeroCta: false,
      })
    ).toBe(false);
  });

  it('shows native CTA when ticket types exist and sales are open', () => {
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'native',
        hasTicketTypes: true,
        customHeroCta: false,
      })
    ).toBe(true);
  });

  it('shows external ticket CTA without requiring local ticket types', () => {
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'external',
        hasTicketTypes: false,
        customHeroCta: false,
      })
    ).toBe(true);
  });

  it('shows when organizer set a custom hero CTA even if sales closed', () => {
    // Codex review round 1 (issue #322): this previously asserted `true` —
    // a custom hero CTA does NOT get to resurrect a hidden ticket CTA. The
    // availability gate always wins first; a custom CTA only overrides the
    // *destination* (label/href) once tickets are not hidden. See the two
    // tests immediately below for the corrected custom-CTA contract.
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'hidden',
        hasTicketTypes: false,
        customHeroCta: true,
      })
    ).toBe(false);
  });

  it('suppresses a custom hero CTA when the ticket CTA is hidden/closed', () => {
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'hidden',
        hasTicketTypes: true,
        customHeroCta: true,
      })
    ).toBe(false);
  });

  it('a native custom hero CTA still requires purchasable inventory', () => {
    // Round-3 review (issue #322): the round-1 fix made this assert `true`
    // for a *native* CTA with zero purchasable ticket types — a custom
    // label/href overriding availability itself, not just the destination,
    // which is exactly the "dead button" bug this whole CTA-gating exercise
    // was meant to eliminate. Corrected to `false`; `customHeroCta` may
    // change *where* the button points, never *whether* it can show for a
    // native (locally-inventoried) ticket flow.
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'native',
        hasTicketTypes: false,
        customHeroCta: true,
      })
    ).toBe(false);
  });

  it('a native custom hero CTA shows once purchasable inventory exists', () => {
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'native',
        hasTicketTypes: true,
        customHeroCta: true,
      })
    ).toBe(true);
  });

  it('an external custom hero CTA shows regardless of local inventory', () => {
    // External ticket URLs have no local TicketType rows to check at all.
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'external',
        hasTicketTypes: false,
        customHeroCta: true,
      })
    ).toBe(true);
  });
});

describe('shouldShowHeroSubmitTalkCta (#322)', () => {
  it('shows only while CFP is open', () => {
    expect(shouldShowHeroSubmitTalkCta({ cfpOpen: true })).toBe(true);
    expect(shouldShowHeroSubmitTalkCta({ cfpOpen: false })).toBe(false);
  });
});

describe('CompanyMarquee empty-state omission (#322)', () => {
  it('renders nothing when items is empty', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, { items: [] })
    );
    expect(html).toBe('');
  });

  it('renders the ticker when items are present', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, {
        items: [
          { name: 'Acme', imageUrl: null, kind: 'company' as const },
        ],
      })
    );
    expect(html).toContain('Acme');
    expect(html).toContain('ata-ticker-track');
  });
});

describe('CompanyMarquee vector marks', () => {
  it('renders SVG marks as grey silhouettes without a white tile', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, {
        items: [{ name: 'Cascade Compute', imageUrl: '/org-marks/cascade-compute.svg', kind: 'company' as const }],
      })
    );
    expect(html).toContain('brightness(0)');
    expect(html).not.toContain('bg-white');
  });

  it('keeps arbitrary SVG logos (not org marks) on the white tile', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, {
        items: [{ name: 'Acme', imageUrl: 'https://cdn.example.com/acme.svg', kind: 'company' as const }],
      })
    );
    expect(html).toContain('bg-white');
    expect(html).not.toContain('brightness(0)');
  });

  it('keeps raster logos on the white tile', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, {
        items: [{ name: 'Acme', imageUrl: '/acme.jpg', kind: 'company' as const }],
      })
    );
    expect(html).toContain('bg-white');
  });
});

describe('CompanyMarquee speedSeconds (2026-08-08 follow-up to #1176)', () => {
  const oneItem = [{ name: 'Acme', imageUrl: null, kind: 'company' as const }];

  it('defaults --marquee-duration to 220s', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, { items: oneItem })
    );
    expect(html).toContain('--marquee-duration:220s');
  });

  it('threads a custom speedSeconds through to the CSS variable', () => {
    const html = renderToStaticMarkup(
      createElement(CompanyMarquee, { items: oneItem, speedSeconds: 90 })
    );
    expect(html).toContain('--marquee-duration:90s');
  });
});

describe('hero headline override fallback (#322)', () => {
  const FALLBACK = {
    name: 'All Things AI 2027',
    description: 'The friendliest AI conference.',
  };

  it('falls back to event name when heroHeadline is unset', () => {
    const resolved = resolveEventPageConfig(null, FALLBACK, { hero: true });
    expect(resolved.heroHeadline).toBe('All Things AI 2027');
  });

  it('uses organizer override when set', () => {
    const resolved = resolveEventPageConfig(
      { heroHeadline: 'Your Launchpad for AI in Business.' },
      FALLBACK,
      { hero: true }
    );
    expect(resolved.heroHeadline).toBe('Your Launchpad for AI in Business.');
  });

  it('treats blank override as unset and falls back to event name', () => {
    const resolved = resolveEventPageConfig(
      { heroHeadline: '   ' },
      FALLBACK,
      { hero: true }
    );
    expect(resolved.heroHeadline).toBe('All Things AI 2027');
  });
});

describe('formatEventFormatLabel / buildHeroMetaChips', () => {
  it('formats IN_PERSON as In person', () => {
    expect(formatEventFormatLabel('IN_PERSON')).toBe('In person');
    expect(formatEventFormatLabel('VIRTUAL')).toBe('Virtual');
    expect(formatEventFormatLabel('HYBRID')).toBe('Hybrid');
  });

  it('builds supporting meta chips in name · date · format order', () => {
    expect(
      buildHeroMetaChips({
        eventName: 'All Things AI 2027',
        dateRange: 'March 22 – 23, 2027',
        eventFormatLabel: 'In person',
      })
    ).toEqual(['All Things AI 2027', 'March 22 – 23, 2027', 'In person']);
  });

  it('skips empty chips', () => {
    expect(
      buildHeroMetaChips({
        eventName: 'Meetup',
        dateRange: '',
        eventFormatLabel: null,
      })
    ).toEqual(['Meetup']);
  });
});

describe('hero "Get Tickets" never shows for zero-purchasable inventory (#322 round 1)', () => {
  const now = new Date('2026-08-01T12:00:00.000Z');

  it('a raw ticketType count > 0 does not by itself make the hero show Get Tickets', () => {
    // Event has three TicketType rows (a raw `_count.ticketTypes` of 3 — the
    // old, buggy signal) but none of them are actually buyable: one is
    // zero-quantity, one is comped, one is sold out.
    const ticketTypes = [
      { id: 'zero-qty', quantity: 0, isComped: false, isScholarship: false },
      { id: 'comped', quantity: 25, isComped: true, isScholarship: false },
      { id: 'sold-out', quantity: 10, isComped: false, isScholarship: false },
    ];
    const inventory = new Map([
      ['zero-qty', { occupied: 0, remaining: 0 }],
      ['comped', { occupied: 0, remaining: 25 }],
      ['sold-out', { occupied: 10, remaining: 0 }],
    ]);

    const hasTicketTypes = heroHasPurchasableTicketTypes(
      ticketTypes,
      inventory,
      now
    );
    expect(hasTicketTypes).toBe(false);

    // Same signal the register page gates on: the hero must agree with it.
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'native',
        hasTicketTypes,
        customHeroCta: false,
      })
    ).toBe(false);
  });

  it('a scholarship-only or out-of-window-only catalog also suppresses the hero CTA', () => {
    const ticketTypes = [
      { id: 'scholarship', quantity: 5, isComped: false, isScholarship: true },
      {
        id: 'not-yet-on-sale',
        quantity: 100,
        isComped: false,
        isScholarship: false,
        saleStartsAt: new Date('2026-09-01T00:00:00.000Z'),
        saleEndsAt: null,
      },
      {
        id: 'sale-ended',
        quantity: 100,
        isComped: false,
        isScholarship: false,
        saleStartsAt: null,
        saleEndsAt: new Date('2026-07-01T00:00:00.000Z'),
      },
    ];
    const inventory = new Map([
      ['scholarship', { occupied: 0, remaining: 5 }],
      ['not-yet-on-sale', { occupied: 0, remaining: 100 }],
      ['sale-ended', { occupied: 0, remaining: 100 }],
    ]);

    expect(heroHasPurchasableTicketTypes(ticketTypes, inventory, now)).toBe(
      false
    );
  });

  it('shows the hero CTA once at least one ticket type is genuinely purchasable', () => {
    const ticketTypes = [
      { id: 'comped', quantity: 25, isComped: true, isScholarship: false },
      { id: 'general', quantity: 100, isComped: false, isScholarship: false },
    ];
    const inventory = new Map([
      ['comped', { occupied: 0, remaining: 25 }],
      ['general', { occupied: 40, remaining: 60 }],
    ]);

    const hasTicketTypes = heroHasPurchasableTicketTypes(
      ticketTypes,
      inventory,
      now
    );
    expect(hasTicketTypes).toBe(true);
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'native',
        hasTicketTypes,
        customHeroCta: false,
      })
    ).toBe(true);
  });
});
