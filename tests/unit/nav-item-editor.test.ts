/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NavItemRow } from '@/lib/nav-items';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock('@/lib/nav-items-actions', () => ({
  deleteNavItem: vi.fn(),
  moveNavItem: vi.fn(),
  upsertNavItem: vi.fn(),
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
});
