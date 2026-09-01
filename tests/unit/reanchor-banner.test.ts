/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #973 re-anchor banner: the confirmation surface must show start AND due
 * before/after (matching apply's write set), apply must send the preview
 * hash, and keep-dismissal is keyed to the proposal identity so an
 * A→B keep / B→C shift / C→B cycle cannot re-hide real drift.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const actionMocks = vi.hoisted(() => ({
  preview: vi.fn(),
  apply: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: actionMocks.refresh }),
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/projects/playbook-actions',
  () => ({
    previewPlaybookReanchorAction: (...args: unknown[]) =>
      actionMocks.preview(...args),
    applyPlaybookReanchorAction: (...args: unknown[]) =>
      actionMocks.apply(...args),
  })
);

import ReanchorBanner, {
  reanchorDismissalKey,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/[projectId]/reanchor-banner';
import { STALE_REANCHOR_PLAN_ERROR } from '../../src/lib/project-reanchor-core';

const PREVIEW = {
  eventStartDate: '2027-04-15',
  appliedAnchorDay: '2027-04-01',
  proposalHash: 'abc123hashofpreview',
  taskChanges: [
    {
      id: 't1',
      title: 'Kickoff window',
      currentStartDay: '2027-03-01',
      newStartDay: '2027-03-16',
      currentDueDay: '2027-04-05',
      newDueDay: '2027-04-05',
    },
  ],
  milestoneChanges: [
    {
      id: 'm1',
      name: 'Program',
      currentDueDay: '2026-12-02',
      newDueDay: '2026-12-16',
    },
  ],
  keptDoneCount: 0,
  keptUnmatchedCount: 0,
  unchangedCount: 0,
};

const BANNER_PROPS = {
  slug: 'ata-2027',
  eventId: 'evt1',
  projectId: 'proj1',
  eventStartDay: '2027-04-15',
  proposalHash: 'hash-applied-A-event-B',
  driftedCount: 2,
};

describe('ReanchorBanner', () => {
  let container: HTMLDivElement;
  let root: Root;
  let storage: Record<string, string>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    storage = {};
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
      clear: () => {
        storage = {};
      },
    });
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    actionMocks.preview.mockReset();
    actionMocks.apply.mockReset();
    actionMocks.refresh.mockReset();
    actionMocks.preview.mockResolvedValue({ success: true, data: PREVIEW });
    actionMocks.apply.mockImplementation(
      async (_slug: string, _eventId: string, _projectId: string, hash: string) => {
        if (hash !== PREVIEW.proposalHash) {
          return { success: false, error: STALE_REANCHOR_PLAN_ERROR };
        }
        return {
          success: true,
          data: { shiftedTasks: 1, shiftedMilestones: 1 },
        };
      }
    );
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  function renderBanner(overrides: Partial<typeof BANNER_PROPS> = {}) {
    act(() => {
      root.render(createElement(ReanchorBanner, { ...BANNER_PROPS, ...overrides }));
    });
  }

  it('shows start and due before/after for every task in the preview', async () => {
    renderBanner();
    const review = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Review')
    );
    expect(review).toBeTruthy();
    await act(async () => {
      review!.click();
    });

    expect(container.textContent).toContain('start 2027-03-01 → 2027-03-16');
    expect(container.textContent).toContain('due 2027-04-05 → 2027-04-05');
    expect(container.textContent).toContain('due 2026-12-02 → 2026-12-16');
    expect(container.textContent).toContain('Kickoff window');
  });

  it('passes the preview proposal hash into apply (never a silent recompute)', async () => {
    renderBanner();
    const review = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Review')
    );
    await act(async () => {
      review!.click();
    });
    const shift = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Shift these dates')
    );
    expect(shift).toBeTruthy();
    await act(async () => {
      shift!.click();
    });
    expect(actionMocks.apply).toHaveBeenCalledWith(
      'ata-2027',
      'evt1',
      'proj1',
      PREVIEW.proposalHash
    );
  });

  it('surfaces stale-hash rejection from apply instead of treating it as success', async () => {
    actionMocks.apply.mockImplementation(async () => ({
      success: false,
      error: STALE_REANCHOR_PLAN_ERROR,
    }));
    renderBanner();
    const review = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Review')
    );
    await act(async () => {
      review!.click();
    });
    const shift = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Shift these dates')
    );
    await act(async () => {
      shift!.click();
    });
    expect(actionMocks.apply).toHaveBeenCalledWith(
      'ata-2027',
      'evt1',
      'proj1',
      PREVIEW.proposalHash
    );
    expect(actionMocks.refresh).not.toHaveBeenCalled();
    // Failed apply must not mark the banner applied/hidden.
    expect(container.textContent).toContain('no longer aligned');
    expect(
      Array.from(container.querySelectorAll('button')).some((b) =>
        (b.textContent ?? '').includes('Shift these dates')
      )
    ).toBe(true);
  });

  it('keys keep-dismissal to the proposal identity so a later cycle re-shows the banner', () => {
    const hashAB = 'hash-applied-A-event-B';
    const hashCB = 'hash-applied-C-event-B';

    renderBanner({ proposalHash: hashAB });
    expect(container.textContent).toContain('no longer aligned');

    const keep = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Keep current dates')
    );
    act(() => {
      keep!.click();
    });
    expect(container.textContent).not.toContain('no longer aligned');
    expect(
      window.localStorage.getItem(reanchorDismissalKey('proj1', hashAB))
    ).toBe('1');

    // Event moved B→C and was shifted (applied-anchor is now C), then
    // moved C→B. Same event day as the keep, different proposal identity.
    act(() => {
      root.render(
        createElement(ReanchorBanner, {
          ...BANNER_PROPS,
          proposalHash: hashCB,
        })
      );
    });
    expect(container.textContent).toContain('no longer aligned');

    // Returning to the dismissed identity stays hidden.
    act(() => {
      root.render(
        createElement(ReanchorBanner, {
          ...BANNER_PROPS,
          proposalHash: hashAB,
        })
      );
    });
    expect(container.textContent).not.toContain('no longer aligned');
  });

  it('does not key dismissal to the current event day alone', () => {
    renderBanner({
      proposalHash: 'hash-applied-A-event-B',
      eventStartDay: '2027-04-15',
    });
    const keep = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Keep current dates')
    );
    act(() => {
      keep!.click();
    });
    expect(
      window.localStorage.getItem('cos-playbook-reanchor-kept:proj1:2027-04-15')
    ).toBeNull();
    expect(
      window.localStorage.getItem(
        reanchorDismissalKey('proj1', 'hash-applied-A-event-B')
      )
    ).toBe('1');
  });
});
