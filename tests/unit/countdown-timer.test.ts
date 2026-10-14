/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { render } from '../helpers/component-render';

const clock = vi.hoisted(() => ({
  remaining: { days: 219, hours: 4, minutes: 5, seconds: 6 } as
    | { days: number; hours: number; minutes: number; seconds: number }
    | null,
}));

vi.mock('@/lib/hooks/use-countdown', () => ({
  useCountdown: () => clock.remaining,
}));

import { CountdownTimer } from '@/components/countdown-timer';
import { hasNotStarted } from '@/lib/countdown-reserve';

const BASE = {
  targetDate: '2027-04-18T13:00:00.000Z',
  eventName: 'All Things AI 2027',
};

describe('CountdownTimer', () => {
  it('links the event name when given a destination', () => {
    const { container } = render(
      createElement(CountdownTimer, { ...BASE, eventHref: '/events/all-things-ai-2027' }),
    );
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      '/events/all-things-ai-2027',
    );
  });

  it('renders the event name as text when there is nowhere else to go', () => {
    const { container } = render(
      createElement(CountdownTimer, { ...BASE, eventHref: null }),
    );
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('All Things AI 2027');
    expect(container.textContent).toContain('219');
  });

  it('holds its space with invisible, aria-hidden digits in server markup (#2292)', () => {
    // The real hook's server snapshot is null: no stale clock in HTML.
    clock.remaining = null;
    const html = renderToStaticMarkup(
      createElement(CountdownTimer, { ...BASE, eventHref: null, reserveSpace: true }),
    );
    expect(html).toContain('All Things AI 2027');
    expect(html).toContain('data-countdown-pending="true"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toMatch(/class="[^"]*invisible/);
    clock.remaining = { days: 219, hours: 4, minutes: 5, seconds: 6 };
  });

  it('reserves nothing in server markup for an event that had already started (#2292)', () => {
    clock.remaining = null;
    const html = renderToStaticMarkup(
      createElement(CountdownTimer, { ...BASE, eventHref: null }),
    );
    expect(html).toBe('');
    clock.remaining = { days: 219, hours: 4, minutes: 5, seconds: 6 };
  });

  it('renders nothing after hydration once the event has started', () => {
    clock.remaining = null;
    const { container } = render(
      createElement(CountdownTimer, { ...BASE, eventHref: null, reserveSpace: true }),
    );
    expect(container.innerHTML).toBe('');
    clock.remaining = { days: 219, hours: 4, minutes: 5, seconds: 6 };
  });
});

describe('hasNotStarted', () => {
  it('is true only while the start is still ahead', () => {
    const now = Date.parse('2027-04-18T12:59:59.000Z');
    expect(hasNotStarted('2027-04-18T13:00:00.000Z', now)).toBe(true);
    expect(hasNotStarted(new Date('2027-04-18T13:00:00.000Z'), now + 1000)).toBe(false);
    expect(hasNotStarted('2027-04-18T13:00:00.000Z', now + 2000)).toBe(false);
  });
});
