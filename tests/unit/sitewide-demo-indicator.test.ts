/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SitewideDemoIndicator } from '@/components/demo-discovery';

const pathnameState = vi.hoisted(() => ({ pathname: '/organizer/venues' }));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameState.pathname,
}));

vi.mock('next/link', () => ({
  default: function MockLink({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) {
    return createElement('a', { href, ...rest }, children);
  },
}));

describe('SitewideDemoIndicator', () => {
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
    pathnameState.pathname = '/organizer/venues';
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders the compact Demo Mode bar when the demo session cookie is active', () => {
    act(() => {
      root.render(
        createElement(SitewideDemoIndicator, {
          active: true,
          eventSlug: 'ai-space-jam-2027',
          scope: 'admin',
        })
      );
    });

    const region = container.querySelector('[data-demo-sitewide-bar="true"]');
    expect(region).toBeTruthy();
    expect(region?.getAttribute('aria-label')).toBe('Demo Mode');
    expect(container.textContent).toContain('Demo Mode');
    expect(container.textContent).toContain('Open Admin Panel');
    expect(container.textContent).toContain('Back to event');
    expect(container.textContent).toContain('Exit');
  });

  it('is absent when the demo session cookie is not present', () => {
    act(() => {
      root.render(
        createElement(SitewideDemoIndicator, {
          active: false,
          eventSlug: null,
          scope: 'admin',
        })
      );
    });

    expect(container.querySelector('[data-demo-sitewide-bar="true"]')).toBeNull();
    expect(container.textContent).not.toContain('Demo Mode');
  });

  it('suppresses on the previewed event admin path (full bar owns chrome)', () => {
    pathnameState.pathname = '/organizer/events/ai-space-jam-2027/analytics';
    act(() => {
      root.render(
        createElement(SitewideDemoIndicator, {
          active: true,
          eventSlug: 'ai-space-jam-2027',
          scope: 'admin',
        })
      );
    });

    expect(container.querySelector('[data-demo-sitewide-bar="true"]')).toBeNull();
  });

  it('shows on sitewide backend routes when active (venues, reviews, root)', () => {
    for (const path of [
      '/organizer',
      '/organizer/venues',
      '/organizer/reviews',
    ]) {
      pathnameState.pathname = path;
      act(() => {
        root.render(
          createElement(SitewideDemoIndicator, {
            active: true,
            eventSlug: 'ai-space-jam-2027',
            scope: 'admin',
          })
        );
      });
      expect(
        container.querySelector('[data-demo-sitewide-bar="true"]'),
        `expected bar on ${path}`
      ).toBeTruthy();
    }
  });
});
