/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  resolveCampaignPhase,
  type CampaignEventState,
  type CampaignHomepageAnchorReadiness,
  type CampaignPhaseCandidate,
} from '@/lib/campaign-phase';

const NOW = new Date('2026-09-15T12:00:00.000Z');

const readyEvent: CampaignEventState = {
  slug: 'orbital-summit',
  status: 'PUBLISHED',
  endDate: new Date('2027-04-20T21:00:00.000Z'),
  ticketSaleOpen: true,
  externalTicketUrl: null,
  allSellableTicketsSoldOut: false,
  scheduleStatus: 'PUBLISHED',
  cfpOpen: true,
};

function phase(
  key: string,
  startsAt: string,
  overrides: Partial<CampaignPhaseCandidate> = {},
): CampaignPhaseCandidate {
  return {
    key,
    label: `Phase ${key}`,
    startsAt: new Date(startsAt),
    ctaText: 'Register',
    ctaHref: '/events/orbital-summit/register',
    altText: 'Schedule',
    altHref: '/events/orbital-summit/schedule',
    showKeys: [`show-${key}`],
    hideKeys: [`hide-${key}`],
    ...overrides,
  };
}

function resolve(
  phases: readonly CampaignPhaseCandidate[],
  event: CampaignEventState = readyEvent,
  isHomepageAnchorReady?: CampaignHomepageAnchorReadiness,
) {
  return resolveCampaignPhase({
    phases,
    now: NOW,
    event,
    isHomepageAnchorReady,
  });
}

describe('resolveCampaignPhase', () => {
  it('ignores future rows and chooses the latest startsAt that has passed', () => {
    const result = resolve([
      phase('past', '2026-08-01T00:00:00.000Z'),
      phase('active', NOW.toISOString()),
      phase('future', '2026-10-01T00:00:00.000Z'),
    ]);

    expect(result?.key).toBe('active');
    expect(result?.startsAt).toBe(NOW.toISOString());
  });

  it('uses key ascending as the deterministic equal-timestamp tie-break', () => {
    const startsAt = '2026-09-01T00:00:00.000Z';
    expect(resolve([phase('zulu', startsAt), phase('alpha', startsAt)])?.key).toBe(
      'alpha',
    );
  });

  it('falls back as a whole phase when the latest primary pair is incomplete', () => {
    const prior = phase('prior', '2026-08-01T00:00:00.000Z');
    const incomplete = phase('latest', '2026-09-01T00:00:00.000Z', {
      label: 'Must not leak',
      ctaText: null,
      ctaHref: '/events/orbital-summit/register',
      showKeys: ['must-not-leak'],
    });

    const result = resolve([prior, incomplete]);

    expect(result?.key).toBe('prior');
    expect(result?.label).toBe('Phase prior');
    expect(result?.showKeys).toEqual(['show-prior']);
  });

  it('omits a malformed or unsafe secondary pair without rejecting the phase', () => {
    const missingText = resolve([
      phase('missing-text', '2026-09-01T00:00:00.000Z', {
        altText: null,
        altHref: '/events/orbital-summit/schedule',
      }),
    ]);
    const unsafeHref = resolve([
      phase('unsafe-href', '2026-09-01T00:00:00.000Z', {
        altText: 'Open',
        altHref: 'javascript:alert(1)',
      }),
    ]);

    expect(missingText?.secondaryCta).toBeNull();
    expect(unsafeHref?.secondaryCta).toBeNull();
  });

  it('gates known event routes on their existing event state', () => {
    const table: Array<{
      href: string;
      event: CampaignEventState;
      ready: boolean;
    }> = [
      {
        href: '/events/orbital-summit/register',
        event: readyEvent,
        ready: true,
      },
      {
        href: '/events/orbital-summit/register',
        event: { ...readyEvent, ticketSaleOpen: false },
        ready: false,
      },
      {
        href: '/events/orbital-summit/register',
        event: { ...readyEvent, allSellableTicketsSoldOut: true },
        ready: false,
      },
      {
        href: '/events/orbital-summit/schedule',
        event: { ...readyEvent, scheduleStatus: 'PUBLISHED' },
        ready: true,
      },
      {
        href: '/events/orbital-summit/schedule',
        event: { ...readyEvent, scheduleStatus: null },
        ready: true,
      },
      {
        href: '/events/orbital-summit/schedule',
        event: { ...readyEvent, scheduleStatus: 'DRAFT' },
        ready: false,
      },
      {
        href: '/events/orbital-summit/cfp',
        event: { ...readyEvent, cfpOpen: true },
        ready: true,
      },
      {
        href: '/events/orbital-summit/cfp',
        event: { ...readyEvent, cfpOpen: false },
        ready: false,
      },
    ];

    for (const [index, entry] of table.entries()) {
      const candidate = phase(`route-${index}`, '2026-09-01T00:00:00.000Z', {
        ctaHref: entry.href,
      });
      expect(resolve([candidate], entry.event) !== null).toBe(entry.ready);
    }
  });

  it('lets the latest phase re-enable its initially hidden CTA target', () => {
    const baseVisibleKeys = new Set<string>();
    const candidate = phase('contact-launch', '2026-09-01T00:00:00.000Z', {
      ctaHref: '#contact',
      showKeys: ['contact-row'],
      hideKeys: [],
    });

    const result = resolve([candidate], readyEvent, ({ href, phase }) => {
      const effectiveKeys = new Set(baseVisibleKeys);
      phase.showKeys.forEach((key) => effectiveKeys.add(key));
      phase.hideKeys.forEach((key) => effectiveKeys.delete(key));
      return href === '#contact' && effectiveKeys.has('contact-row');
    });

    expect(result?.key).toBe('contact-launch');
    expect(result?.primaryCta.href).toBe('#contact');
  });

  it('falls back by whole phase when a phase hides its own CTA target', () => {
    const baseVisibleKeys = new Set(['contact-row']);
    const result = resolve(
      [
        phase('prior', '2026-08-01T00:00:00.000Z', {
          ctaText: 'Learn more',
          ctaHref: 'https://example.com/learn',
        }),
        phase('hide-contact', '2026-09-01T00:00:00.000Z', {
          ctaHref: '/#contact',
          showKeys: [],
          hideKeys: ['contact-row'],
        }),
      ],
      readyEvent,
      ({ href, phase }) => {
        const effectiveKeys = new Set(baseVisibleKeys);
        phase.showKeys.forEach((key) => effectiveKeys.add(key));
        phase.hideKeys.forEach((key) => effectiveKeys.delete(key));
        return href === '/#contact' && effectiveKeys.has('contact-row');
      },
    );

    expect(result?.key).toBe('prior');
    expect(result?.primaryCta).toEqual({
      text: 'Learn more',
      href: 'https://example.com/learn',
      external: true,
    });
    expect(result?.hideKeys).toEqual(['hide-prior']);
  });

  it('delegates future safe homepage anchors without a resolver map change', () => {
    const isHomepageAnchorReady = vi.fn(({ href, phase }) => {
      return href === '/#livestream-stage' && phase.key === 'livestream';
    });
    const candidate = phase('livestream', '2026-09-01T00:00:00.000Z', {
      ctaHref: '/#livestream-stage',
      showKeys: ['future-renderer-row'],
      hideKeys: ['legacy-row'],
    });

    expect(
      resolve([candidate], readyEvent, isHomepageAnchorReady)?.primaryCta.href,
    ).toBe('/#livestream-stage');
    expect(isHomepageAnchorReady).toHaveBeenCalledWith({
      href: '/#livestream-stage',
      phase: {
        key: 'livestream',
        showKeys: ['future-renderer-row'],
        hideKeys: ['legacy-row'],
      },
    });
  });

  it('fails homepage anchors closed when the callback is absent or throws', () => {
    const candidate = phase('contact', '2026-09-01T00:00:00.000Z', {
      ctaHref: '#contact',
    });

    expect(resolve([candidate])).toBeNull();
    expect(
      resolve([candidate], readyEvent, () => {
        throw new Error('overlay unavailable');
      }),
    ).toBeNull();
  });

  it('accepts normalized public HTTPS without fetching and rejects unsafe destinations', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const external = resolve([
      phase('external', '2026-09-01T00:00:00.000Z', {
        ctaHref: ' HTTPS://Tickets.Example.COM./buy ',
      }),
    ]);

    expect(external?.primaryCta).toEqual({
      text: 'Register',
      href: 'https://tickets.example.com/buy',
      external: true,
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    for (const href of [
      'http://tickets.example.com/buy',
      'javascript:alert(1)',
      'https://localhost/private',
      '/events/orbital-summit/not-a-route',
      '/#unknown',
    ]) {
      expect(
        resolve([
          phase('unsafe', '2026-09-01T00:00:00.000Z', { ctaHref: href }),
        ]),
      ).toBeNull();
    }
    fetchSpy.mockRestore();
  });

  it('falls back past a not-ready latest destination without mixing phases', () => {
    const result = resolve([
      phase('safe', '2026-08-01T00:00:00.000Z', {
        ctaText: 'Learn more',
        ctaHref: 'https://example.com/learn',
      }),
      phase('closed-cfp', '2026-09-01T00:00:00.000Z', {
        label: 'CFP phase',
        ctaText: 'Submit',
        ctaHref: '/events/orbital-summit/cfp',
        altText: 'Unsafe secondary',
        altHref: 'https://localhost/private',
        hideKeys: ['current-phase-only'],
      }),
    ], { ...readyEvent, cfpOpen: false });

    expect(result?.key).toBe('safe');
    expect(result?.label).toBe('Phase safe');
    expect(result?.primaryCta.text).toBe('Learn more');
    expect(result?.hideKeys).toEqual(['hide-safe']);
  });

  it('returns a frozen, plain, JSON-serializable copy with no Date or Prisma row', () => {
    const candidate = phase('frozen', '2026-09-01T00:00:00.000Z');
    const result = resolve([candidate]);

    expect(result).not.toBeNull();
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.primaryCta)).toBe(true);
    expect(Object.isFrozen(result?.secondaryCta)).toBe(true);
    expect(Object.isFrozen(result?.showKeys)).toBe(true);
    expect(Object.isFrozen(result?.hideKeys)).toBe(true);
    expect(result?.startsAt).toBe('2026-09-01T00:00:00.000Z');
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(result?.showKeys).not.toBe(candidate.showKeys);
    expect(result?.hideKeys).not.toBe(candidate.hideKeys);
  });
});
