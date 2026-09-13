/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  seedRowsFromNavEntries,
  type NavItemRow,
} from '@/lib/nav-items';
import { publicEventNav } from '@/lib/public-event-nav';

const actionMocks = vi.hoisted(() => ({
  deleteNavItem: vi.fn(),
  moveNavItem: vi.fn(),
  upsertNavItem: vi.fn(),
  materializeEventHeaderNav: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: actionMocks.refresh }),
}));

vi.mock('@/lib/nav-items-actions', () => ({
  deleteNavItem: actionMocks.deleteNavItem,
  moveNavItem: actionMocks.moveNavItem,
  upsertNavItem: actionMocks.upsertNavItem,
  materializeEventHeaderNav: actionMocks.materializeEventHeaderNav,
}));

import { NavItemEditor } from '@/components/organizer/nav-item-editor';

function row(overrides: Partial<NavItemRow> & { id: string }): NavItemRow {
  return {
    label: overrides.id,
    href: `/${overrides.id}`,
    visible: true,
    external: false,
    order: 0,
    parentId: null,
    ...overrides,
  };
}

function renderEditor(initialRows: NavItemRow[]): HTMLDivElement {
  const markup = renderToStaticMarkup(
    createElement(NavItemEditor, {
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: 'evt_1',
      title: 'Event header',
      registerHref: '/events/demo/register',
      initialRows,
      allowGroups: true,
    })
  );
  const container = document.createElement('div');
  container.innerHTML = markup;
  return container;
}

describe('NavItemEditor', () => {
  it('does not warn about Register while built-in defaults are active', () => {
    const container = renderEditor([]);
    expect(container.textContent).not.toContain('No visible link points to Register');
  });

  it('warns when a matching row is unreachable under a hidden parent', () => {
    const container = renderEditor([
      row({ id: 'group', href: '#', visible: false }),
      row({
        id: 'register',
        href: '/events/demo/register',
        parentId: 'group',
        visible: true,
      }),
    ]);
    expect(container.textContent).toContain('No visible link points to Register');
  });

  it('renders list items as direct ul children', () => {
    const container = renderEditor([
      row({ id: 'group', href: '#' }),
      row({ id: 'news', href: '/events/demo/news', parentId: 'group' }),
    ]);
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelector('ul > div')).toBeNull();
  });

  it('seeded-defaults-shown-when-zero-rows: renders live default labels with Default badge', () => {
    const seeded = seedRowsFromNavEntries(
      publicEventNav('demo', { showRegister: true, cfpOpen: false })
    );
    const container = renderEditor(seeded);
    expect(container.textContent).toContain('Participate');
    expect(container.textContent).toContain('Schedule');
    expect(container.textContent).toContain('Speakers');
    expect(container.textContent).toContain('Sponsors');
    expect(container.textContent).toContain('Partners');
    expect(container.textContent).toContain('Event Info');
    // #1983: the DEFAULT preview mirrors publicEventNav, so the old names are gone.
    expect(container.textContent).not.toContain('Get Involved');
    expect(container.textContent).not.toMatch(/\bAbout\b/);
    expect(container.textContent).toContain('Register');
    // At least one Default badge (seeded preview, not yet persisted).
    expect(container.textContent).toMatch(/Default/);
    expect(container.textContent).not.toContain(
      'No custom links yet — the public site is showing its built-in defaults'
    );
  });

  it('does not show Default badge on real saved rows', () => {
    const container = renderEditor([
      row({ id: 'cl_real', label: 'Schedule', href: '/events/demo/schedule' }),
    ]);
    expect(container.textContent).toContain('Schedule');
    expect(container.textContent).not.toMatch(/\bDefault\b/);
  });
});

describe('NavItemEditor first-save materialize (#1223)', () => {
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
    actionMocks.materializeEventHeaderNav.mockResolvedValue({ ok: true });
    actionMocks.upsertNavItem.mockResolvedValue({ ok: true });
    actionMocks.refresh.mockReset();
    actionMocks.materializeEventHeaderNav.mockClear();
    actionMocks.upsertNavItem.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('first-save-persists-all-visible-items-not-just-the-edited-one', async () => {
    const seeded = seedRowsFromNavEntries(
      publicEventNav('demo', { showRegister: true, cfpOpen: false })
    );

    await act(async () => {
      root.render(
        createElement(NavItemEditor, {
          scope: 'EVENT',
          placement: 'HEADER',
          eventId: 'evt_1',
          title: 'Event header',
          registerHref: '/events/demo/register',
          initialRows: seeded,
          allowGroups: true,
        })
      );
    });

    // Hide Schedule (a single-item mutation from the organizer's POV).
    const hideSchedule = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label]')
    ).find((b) => b.getAttribute('aria-label') === 'Hide Schedule');
    expect(hideSchedule).toBeDefined();

    await act(async () => {
      hideSchedule?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // Wait for the transition + async action.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(actionMocks.upsertNavItem).not.toHaveBeenCalled();
    expect(actionMocks.materializeEventHeaderNav).toHaveBeenCalledTimes(1);
    const payload = actionMocks.materializeEventHeaderNav.mock.calls[0]![0] as {
      eventId: string;
      items: Array<{ label: string; visible: boolean }>;
    };
    expect(payload.eventId).toBe('evt_1');
    // Full working set, not just Schedule.
    expect(payload.items.length).toBe(seeded.length);
    expect(payload.items.map((i) => i.label)).toEqual(
      expect.arrayContaining([
        'Participate',
        'Schedule',
        'Speakers',
        'Sponsors',
        'Partners',
        'Event Info',
        'Register',
      ])
    );
    const schedule = payload.items.find((i) => i.label === 'Schedule');
    expect(schedule?.visible).toBe(false);
    // Unrelated defaults stay visible.
    expect(payload.items.find((i) => i.label === 'Speakers')?.visible).toBe(true);
  });
});
