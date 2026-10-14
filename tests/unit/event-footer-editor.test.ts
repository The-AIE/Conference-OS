/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ataiFooterColumnsAsNavGroups } from '@/lib/atai-site-chrome';
import {
  defaultEventFooterNav,
  seedRowsFromNavEntries,
  type NavItemRow,
} from '@/lib/nav-items';

const actionMocks = vi.hoisted(() => ({
  deleteNavItem: vi.fn(),
  materializeEventFooterNav: vi.fn(),
  materializeSiteFooterNav: vi.fn(),
  reorderNavSiblings: vi.fn(),
  upsertNavItem: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: actionMocks.refresh }),
}));

vi.mock('@/lib/nav-items-actions', () => ({
  deleteNavItem: actionMocks.deleteNavItem,
  materializeEventFooterNav: actionMocks.materializeEventFooterNav,
  materializeSiteFooterNav: actionMocks.materializeSiteFooterNav,
  reorderNavSiblings: actionMocks.reorderNavSiblings,
  upsertNavItem: actionMocks.upsertNavItem,
}));

// dnd-kit needs a light browser surface; jsdom is enough for static markup
// and click-driven materialize tests (we do not drive real pointer drags).
import { EventFooterEditor } from '@/components/organizer/event-footer-editor';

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
    createElement(EventFooterEditor, {
      eventId: 'evt_1',
      eventSlug: 'demo',
      title: 'Event footer columns',
      initialRows,
    })
  );
  const container = document.createElement('div');
  container.innerHTML = markup;
  return container;
}

describe('EventFooterEditor', () => {
  it('seeded-defaults-shown-when-zero-rows: renders default columns with Default badge', () => {
    const seeded = seedRowsFromNavEntries(defaultEventFooterNav('demo'));
    const container = renderEditor(seeded);
    expect(container.textContent).toContain('Conference');
    expect(container.textContent).toContain('Community');
    expect(container.textContent).toContain('Connect');
    expect(container.textContent).toContain('Schedule');
    expect(container.textContent).toContain('Sponsors');
    expect(container.textContent).toContain('Policies');
    expect(container.textContent).toMatch(/Default/);
    expect(container.textContent).not.toContain(
      'No footer columns yet — the public site is showing its built-in flat link list'
    );
  });

  it('does not show Default badge on real saved rows', () => {
    const container = renderEditor([
      row({ id: 'cl_real', label: 'Conference', href: '#' }),
      row({
        id: 'cl_link',
        label: 'Schedule',
        href: '/events/demo/schedule',
        parentId: 'cl_real',
      }),
    ]);
    expect(container.textContent).toContain('Conference');
    expect(container.textContent).toContain('Schedule');
    expect(container.textContent).not.toMatch(/\bDefault\b/);
  });
});

describe('EventFooterEditor first-save materialize (#1232)', () => {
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
    actionMocks.materializeEventFooterNav.mockResolvedValue({ ok: true });
    actionMocks.materializeSiteFooterNav.mockResolvedValue({ ok: true });
    actionMocks.upsertNavItem.mockResolvedValue({ ok: true });
    actionMocks.refresh.mockReset();
    actionMocks.materializeEventFooterNav.mockClear();
    actionMocks.materializeSiteFooterNav.mockClear();
    actionMocks.upsertNavItem.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('first-save-persists-all-visible-items-not-just-the-edited-one', async () => {
    const seeded = seedRowsFromNavEntries(defaultEventFooterNav('demo'));

    await act(async () => {
      root.render(
        createElement(EventFooterEditor, {
          eventId: 'evt_1',
          eventSlug: 'demo',
          title: 'Event footer columns',
          initialRows: seeded,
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

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(actionMocks.upsertNavItem).not.toHaveBeenCalled();
    expect(actionMocks.materializeEventFooterNav).toHaveBeenCalledTimes(1);
    const payload = actionMocks.materializeEventFooterNav.mock.calls[0]![0] as {
      eventId: string;
      items: Array<{ label: string; visible: boolean }>;
    };
    expect(payload.eventId).toBe('evt_1');
    // Full working set, not just Schedule.
    expect(payload.items.length).toBe(seeded.length);
    expect(payload.items.map((i) => i.label)).toEqual(
      expect.arrayContaining([
        'Conference',
        'Community',
        'Connect',
        'Schedule',
        'Speakers',
        'Sponsors',
        'Policies',
      ])
    );
    const schedule = payload.items.find((i) => i.label === 'Schedule');
    expect(schedule?.visible).toBe(false);
    expect(payload.items.find((i) => i.label === 'Speakers')?.visible).toBe(
      true
    );
  });

  it('a SITE footer first save persists every seeded ATA column', async () => {
    const seeded = seedRowsFromNavEntries(ataiFooterColumnsAsNavGroups());
    actionMocks.materializeSiteFooterNav.mockResolvedValue({ ok: true });

    await act(async () => {
      root.render(
        createElement(EventFooterEditor, {
          scope: 'SITE',
          title: 'Site footer columns',
          initialRows: seeded,
        })
      );
    });

    const hideMeetups = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label]')
    ).find((button) => button.getAttribute('aria-label') === 'Hide Meetups');
    expect(hideMeetups).toBeDefined();

    await act(async () => {
      hideMeetups?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(actionMocks.materializeEventFooterNav).not.toHaveBeenCalled();
    expect(actionMocks.upsertNavItem).not.toHaveBeenCalled();
    expect(actionMocks.materializeSiteFooterNav).toHaveBeenCalledTimes(1);
    const payload = actionMocks.materializeSiteFooterNav.mock.calls[0]![0] as {
      eventId?: string;
      items: Array<{ label: string; href: string; external: boolean; visible: boolean }>;
    };
    expect(payload.eventId).toBeUndefined();
    expect(payload.items.length).toBe(seeded.length);
    expect(payload.items.map((item) => item.label)).toEqual(
      expect.arrayContaining(['Conference', 'Community', 'Connect', 'Meetups', 'LinkedIn'])
    );
    const meetups = payload.items.find((item) => item.label === 'Meetups');
    expect(meetups?.visible).toBe(false);
    expect(meetups?.href).toBe('https://allthingsai.org/meetups');
    expect(meetups?.external).toBe(false);
    const contact = payload.items.find((item) => item.label === 'Contact Us');
    expect(contact?.href).toBe('https://allthingsai.org/contact');
    expect(contact?.external).toBe(false);
    const linkedin = payload.items.find((item) => item.label === 'LinkedIn');
    expect(linkedin?.external).toBe(true);
    expect(linkedin?.visible).toBe(true);
  });
});
