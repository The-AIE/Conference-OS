/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
    expect(
      shouldShowHeroGetTicketsCta({
        ticketCtaKind: 'hidden',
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
