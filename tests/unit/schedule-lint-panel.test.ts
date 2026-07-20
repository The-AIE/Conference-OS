/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScheduleLintPanel } from '../../src/app/(admin)/organizer/events/[slug]/schedule/components/schedule-lint-panel';
import type { ScheduleLintFinding } from '@/lib/schedule-lint';

const findings: ScheduleLintFinding[] = [
  {
    id: 'room-overlap:alpha:beta',
    code: 'room-overlap',
    severity: 'error',
    message: 'Alpha and Beta overlap in Main Hall.',
    sessionIds: ['alpha', 'beta'],
    sessionTitles: ['Alpha', 'Beta'],
    startsAt: Date.parse('2027-04-08T14:00:00.000Z'),
  },
  {
    id: 'missing-room:gamma',
    code: 'missing-room',
    severity: 'warning',
    message: 'Gamma needs a room assigned from this event.',
    sessionIds: ['gamma'],
    sessionTitles: ['Gamma'],
    startsAt: Date.parse('2027-04-08T15:00:00.000Z'),
  },
];

describe('schedule lint panel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('dismisses and restores findings without blocking or persisting them', async () => {
    await act(async () => {
      root.render(createElement(ScheduleLintPanel, { findings, revision: 'revision-one' }));
    });

    const panel = container.querySelector('section[aria-labelledby="schedule-lint-heading"]');
    const dismiss = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss room-overlap finding for Alpha and Beta"]'
    );
    expect(panel).not.toBeNull();
    expect(container.querySelectorAll('[data-finding-id]')).toHaveLength(2);
    expect(dismiss?.className).toContain('min-h-11');
    expect(dismiss?.className).toContain('min-w-11');

    act(() => dismiss?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    expect(container.querySelector('[data-finding-id="room-overlap:alpha:beta"]')).toBeNull();
    expect(container.textContent).toContain('1 visible of 2');

    const restore = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes('Restore dismissed')
    );
    act(() => restore?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(container.querySelectorAll('[data-finding-id]')).toHaveLength(2);
  });

  it('resets local dismissals when relevant schedule data changes', async () => {
    await act(async () => {
      root.render(createElement(ScheduleLintPanel, { findings, revision: 'revision-one' }));
    });
    const dismiss = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss room-overlap finding for Alpha and Beta"]'
    );
    act(() => dismiss?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(container.querySelector('[data-finding-id="room-overlap:alpha:beta"]')).toBeNull();

    await act(async () => {
      root.render(createElement(ScheduleLintPanel, { findings, revision: 'revision-two' }));
    });

    expect(container.querySelector('[data-finding-id="room-overlap:alpha:beta"]')).not.toBeNull();
    expect(container.textContent).toContain('2 visible of 2');
  });
});
