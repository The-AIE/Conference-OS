/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from '../helpers/component-render';

vi.mock('@/lib/hooks/use-countdown', () => ({
  useCountdown: () => ({ days: 219, hours: 4, minutes: 5, seconds: 6 }),
}));

import { CountdownTimer } from '@/components/countdown-timer';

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
});
