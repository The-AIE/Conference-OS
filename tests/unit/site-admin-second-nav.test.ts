/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFile } from 'node:fs/promises';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const navState = vi.hoisted(() => ({ pathname: '/organizer/admin' }));

vi.mock('next/navigation', () => ({
  usePathname: () => navState.pathname,
}));

import SiteAdminShell, {
  isSiteAdminNavItemActive,
  SITE_ADMIN_INDEX_HREF,
  SITE_ADMIN_TOOL_NAV,
} from '../../src/app/(admin)/organizer/admin/site-admin-shell';

const EXPECTED_TOOL_HREFS = [
  '/organizer/admin/karma',
  '/organizer/admin/badges',
  '/organizer/admin/users',
  '/organizer/admin/mcp-access',
  '/organizer/admin/hardening',
  '/organizer/admin/integrations',
  '/organizer/admin/esp',
  '/organizer/admin/navigation',
  '/organizer/admin/demo-mode',
  '/organizer/admin/qa-mode',
  '/organizer/admin/test-mode',
  '/organizer/admin/system',
  '/organizer/admin/updates',
] as const;

describe('isSiteAdminNavItemActive', () => {
  it('matches an exact pathname and ignores trailing slashes', () => {
    expect(isSiteAdminNavItemActive('/organizer/admin/karma', '/organizer/admin/karma')).toBe(
      true
    );
    expect(isSiteAdminNavItemActive('/organizer/admin/karma/', '/organizer/admin/karma')).toBe(
      true
    );
  });

  it('does not prefix-match the index onto a tool, or a tool onto a sibling', () => {
    expect(isSiteAdminNavItemActive('/organizer/admin', '/organizer/admin/karma')).toBe(false);
    expect(isSiteAdminNavItemActive('/organizer/admin/karma', '/organizer/admin')).toBe(false);
    expect(isSiteAdminNavItemActive('/organizer/admin/karma', '/organizer/admin/badges')).toBe(
      false
    );
    expect(
      isSiteAdminNavItemActive('/organizer/admin/karma/extra', '/organizer/admin/karma')
    ).toBe(false);
  });
});

describe('site admin second-level nav (#1729)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    navState.pathname = '/organizer/admin';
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

  async function renderShell(pathname: string) {
    navState.pathname = pathname;
    await act(async () => {
      root.render(
        createElement(SiteAdminShell, null, createElement('p', null, 'Admin content'))
      );
    });
  }

  function desktopNav(): HTMLElement {
    const nav = container.querySelector<HTMLElement>('#site-admin-desktop-navigation');
    expect(nav).not.toBeNull();
    return nav!;
  }

  it('renders every tool link with the correct hrefs and a link back to /organizer/admin', async () => {
    await renderShell('/organizer/admin/karma');

    const desktopLinks = Array.from(
      desktopNav().querySelectorAll<HTMLAnchorElement>('a')
    );
    expect(desktopLinks.map((a) => a.getAttribute('href'))).toEqual([...EXPECTED_TOOL_HREFS]);
    expect(desktopLinks.map((a) => a.textContent?.trim())).toEqual(
      SITE_ADMIN_TOOL_NAV.map((item) => item.title)
    );

    const backLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>(`a[href="${SITE_ADMIN_INDEX_HREF}"]`)
    );
    expect(backLinks.length).toBeGreaterThan(0);
    expect(backLinks.some((a) => a.textContent?.includes('Site administration'))).toBe(true);

    expect(EXPECTED_TOOL_HREFS).toHaveLength(13);
  });

  it('marks the matching tool as the current page and not its siblings', async () => {
    await renderShell('/organizer/admin/esp');

    const desktopLinks = Array.from(
      desktopNav().querySelectorAll<HTMLAnchorElement>('a')
    );
    const active = desktopLinks.filter((a) => a.getAttribute('aria-current') === 'page');
    expect(active).toHaveLength(1);
    expect(active[0]?.getAttribute('href')).toBe('/organizer/admin/esp');
    expect(active[0]?.className).toContain('bg-blue-600/20');
    expect(active[0]?.className).toContain('text-blue-400');

    for (const link of desktopLinks) {
      if (link.getAttribute('href') === '/organizer/admin/esp') continue;
      expect(link.getAttribute('aria-current')).toBeNull();
      expect(link.className).not.toContain('bg-blue-600/20');
      expect(link.className).toContain('text-gray-400');
    }

    const backLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>(`a[href="${SITE_ADMIN_INDEX_HREF}"]`)
    );
    expect(backLinks.every((a) => a.getAttribute('aria-current') !== 'page')).toBe(true);
  });

  it('marks the index back-link current on /organizer/admin and leaves tools inactive', async () => {
    await renderShell('/organizer/admin');

    const desktopLinks = Array.from(
      desktopNav().querySelectorAll<HTMLAnchorElement>('a')
    );
    expect(desktopLinks.every((a) => a.getAttribute('aria-current') !== 'page')).toBe(true);
    expect(
      desktopLinks.every((a) => !a.className.includes('bg-blue-600/20'))
    ).toBe(true);

    const backLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>(`a[href="${SITE_ADMIN_INDEX_HREF}"]`)
    );
    expect(backLinks.length).toBeGreaterThan(0);
    expect(backLinks.some((a) => a.getAttribute('aria-current') === 'page')).toBe(true);
  });
});

describe('site admin layout (#1729) source contracts', () => {
  it('wraps children in the shell and adds no auth checks of its own', async () => {
    const layoutSource = await readFile(
      'src/app/(admin)/organizer/admin/layout.tsx',
      'utf8'
    );
    expect(layoutSource).toContain('SiteAdminShell');
    expect(layoutSource).toContain('{children}');
    expect(layoutSource).not.toMatch(/from ['"]@\/lib\/authz['"]/);
    expect(layoutSource).not.toMatch(/from ['"]@\/lib\/auth['"]/);
    expect(layoutSource).not.toMatch(/\brequireAuthorized\s*\(/);
    expect(layoutSource).not.toMatch(/\brequireAdmin\s*\(/);
  });
});
