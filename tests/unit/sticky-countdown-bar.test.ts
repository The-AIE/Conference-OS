/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * The site-wide countdown bar: carries the event's CTA when there is one, and
 * never links to the page it is already on (review 2026-09-10: the fixed bar
 * was a 1152×36 self-link on the featured event's page).
 */
import { createElement } from 'react';
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../helpers/component-render';

const { pathname } = vi.hoisted(() => ({ pathname: { current: '/' } }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));
vi.mock('@/lib/hooks/use-countdown', () => ({
  useCountdown: (target: string | null) =>
    target ? { days: 219, hours: 4, minutes: 5, seconds: 6 } : null,
}));

import { StickyCountdownBar } from '@/components/sticky-countdown-bar';

function mockNextEvent(body: Record<string, unknown> | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => body })),
  );
}

const EVENT = {
  name: 'All Things AI 2027',
  slug: 'all-things-ai-2027',
  startDate: '2027-04-18T13:00:00.000Z',
};

async function renderBar() {
  const view = render(createElement(StickyCountdownBar));
  await waitFor(() =>
    expect(view.container.querySelector('[role="complementary"]')).not.toBeNull(),
  );
  return view.container;
}

describe('StickyCountdownBar', () => {
  beforeEach(() => {
    pathname.current = '/';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("links to the CTA and shows its label, even on the event's own page", async () => {
    pathname.current = '/events/all-things-ai-2027';
    mockNextEvent({
      ...EVENT,
      cta: {
        label: 'Get the announcements',
        href: '/events/all-things-ai-2027/save-the-date',
        external: false,
      },
    });
    const container = await renderBar();
    const link = container.querySelector('a');

    expect(link?.getAttribute('href')).toBe('/events/all-things-ai-2027/save-the-date');
    expect(link?.getAttribute('target')).toBeNull();
    expect(container.querySelector('[data-countdown-cta]')?.textContent).toContain(
      'Get the announcements',
    );
  });

  it('opens an external CTA in a new tab', async () => {
    mockNextEvent({
      ...EVENT,
      cta: { label: 'Get tickets', href: 'https://tickets.example.test/ata', external: true },
    });
    const link = (await renderBar()).querySelector('a');

    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('never links to the page it is on when there is no CTA', async () => {
    pathname.current = '/events/all-things-ai-2027';
    mockNextEvent({ ...EVENT, cta: null });
    const container = await renderBar();

    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('All Things AI 2027');
  });

  it('links to the event page from anywhere else when there is no CTA', async () => {
    pathname.current = '/news';
    mockNextEvent({ ...EVENT });
    const link = (await renderBar()).querySelector('a');

    expect(link?.getAttribute('href')).toBe('/events/all-things-ai-2027');
  });
});
