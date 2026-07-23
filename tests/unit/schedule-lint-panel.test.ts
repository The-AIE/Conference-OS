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

const trackPopularity = {
  available: true,
  lookbackDays: 90,
  uniqueVisitorsByTrackId: {},
};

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

  const renderPanel = async (
    panelFindings: readonly ScheduleLintFinding[],
    revision: string
  ) => {
    await act(async () => {
      root.render(
        createElement(ScheduleLintPanel, {
          key: revision,
          findings: panelFindings,
          trackPopularity,
        })
      );
    });
  };

  const dismissButton = (finding: ScheduleLintFinding) =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="Dismiss ${finding.code} finding for ${finding.sessionTitles.join(' and ')}"]`
    );

  const activate = (button: HTMLButtonElement | null) => {
    act(() => {
      button?.focus();
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };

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
    await renderPanel(findings, 'revision-one');

    const panel = container.querySelector('section[aria-labelledby="schedule-lint-heading"]');
    const dismiss = dismissButton(findings[0]);
    expect(panel).not.toBeNull();
    expect(container.textContent).toContain('top two scheduled tracks or top quarter');
    expect(container.textContent).toContain('cutoff ties are included');
    expect(container.querySelectorAll('[data-finding-id]')).toHaveLength(2);
    expect(dismiss?.className).toContain('min-h-11');
    expect(dismiss?.className).toContain('min-w-11');

    activate(dismiss);

    expect(container.querySelector('[data-finding-id="room-overlap:alpha:beta"]')).toBeNull();
    expect(container.textContent).toContain('1 visible of 2');

    const restore = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes('Restore dismissed')
    ) ?? null;
    activate(restore);
    expect(container.querySelectorAll('[data-finding-id]')).toHaveLength(2);
    expect(document.activeElement).toBe(dismissButton(findings[0]));
  });

  it('does not revive old dismissals when a keyed revision changes from A to B to A', async () => {
    await renderPanel(findings, 'revision-a');
    activate(dismissButton(findings[0]));
    expect(container.querySelector('[data-finding-id="room-overlap:alpha:beta"]')).toBeNull();

    await renderPanel(findings, 'revision-b');
    expect(container.querySelectorAll('[data-finding-id]')).toHaveLength(2);
    activate(dismissButton(findings[1]));
    expect(container.querySelector('[data-finding-id="missing-room:gamma"]')).toBeNull();

    await renderPanel(findings, 'revision-a');
    expect(container.querySelectorAll('[data-finding-id]')).toHaveLength(2);
    expect(container.querySelector('[data-finding-id="room-overlap:alpha:beta"]')).not.toBeNull();
    expect(container.textContent).toContain('2 visible of 2');
  });

  it('moves focus to the next finding after dismissing the focused item', async () => {
    await renderPanel(findings, 'focus-next');

    activate(dismissButton(findings[0]));

    expect(document.activeElement).toBe(dismissButton(findings[1]));
  });

  it('moves focus to the previous finding when the focused last item is dismissed', async () => {
    await renderPanel(findings, 'focus-previous');

    activate(dismissButton(findings[1]));

    expect(document.activeElement).toBe(dismissButton(findings[0]));
  });

  it('moves focus to the live status when no findings remain', async () => {
    await renderPanel(findings.slice(0, 1), 'focus-status');

    activate(dismissButton(findings[0]));

    expect(document.activeElement).toBe(container.querySelector('[role="status"]'));
  });

  it('discloses analytics degradation without claiming every check passed', async () => {
    await act(async () => {
      root.render(
        createElement(ScheduleLintPanel, {
          findings: [],
          trackPopularity: { ...trackPopularity, available: false },
        })
      );
    });

    expect(container.textContent).toContain('Track popularity could not be loaded');
    expect(container.textContent).toContain('No issues found in the checks that ran');
  });
});
