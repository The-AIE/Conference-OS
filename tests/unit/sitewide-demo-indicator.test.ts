/** @vitest-environment node
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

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
    children?: unknown;
    [key: string]: unknown;
  }) {
    return createElement('a', { href, ...rest }, children as never);
  },
}));

import {
  DemoPreviewContinueButton,
  SitewideDemoIndicator,
} from '@/components/demo-discovery';

function renderHtml(props: {
  active?: boolean;
  eventSlug?: string | null;
  scope?: 'all' | 'admin' | 'public';
}): string {
  return renderToStaticMarkup(createElement(SitewideDemoIndicator, props));
}

describe('SitewideDemoIndicator', () => {
  it('renders the compact Demo Mode bar when the demo session is active', () => {
    pathnameState.pathname = '/organizer/venues';
    const html = renderHtml({
      active: true,
      eventSlug: 'ai-space-jam-2027',
      scope: 'admin',
    });
    expect(html).toContain('data-demo-sitewide-bar="true"');
    expect(html).toContain('aria-label="Demo Mode"');
    expect(html).toContain('Demo Mode');
    expect(html).toContain('Open Admin Panel');
    expect(html).toContain('Back to event');
    expect(html).toContain('Exit');
  });

  it('is absent when the demo session is not active', () => {
    pathnameState.pathname = '/organizer/venues';
    const html = renderHtml({ active: false, eventSlug: null, scope: 'admin' });
    expect(html).toBe('');
  });

  it('suppresses on the previewed event admin path (full bar owns chrome)', () => {
    pathnameState.pathname = '/organizer/events/ai-space-jam-2027/analytics';
    const html = renderHtml({
      active: true,
      eventSlug: 'ai-space-jam-2027',
      scope: 'admin',
    });
    expect(html).toBe('');
  });

  it('shows on sitewide backend routes when active (venues, reviews, root)', () => {
    for (const p of ['/organizer/venues', '/organizer/reviews', '/organizer']) {
      pathnameState.pathname = p;
      const html = renderHtml({
        active: true,
        eventSlug: 'ai-space-jam-2027',
        scope: 'admin',
      });
      expect(html).toContain('data-demo-sitewide-bar="true"');
    }
  });

  // #1210 — layouts pass active from readDemoSessionCookies (cookie AND demoMode).
  it('cookie present + demo mode OFF (active=false) → banner hidden', () => {
    pathnameState.pathname = '/organizer/admin/demo-mode';
    const html = renderHtml({
      active: false,
      eventSlug: 'ai-space-jam-2027',
      scope: 'admin',
    });
    expect(html).toBe('');
  });

  it('cookie present + demo mode ON (active=true) → banner shows', () => {
    pathnameState.pathname = '/organizer/admin/demo-mode';
    const html = renderHtml({
      active: true,
      eventSlug: 'ai-space-jam-2027',
      scope: 'admin',
    });
    expect(html).toContain('data-demo-sitewide-bar="true"');
  });

  it('no session (active=false, no slug) → banner hidden', () => {
    pathnameState.pathname = '/organizer/venues';
    const html = renderHtml({ active: false, eventSlug: null, scope: 'admin' });
    expect(html).toBe('');
  });
});

describe('DemoPreviewContinueButton (#1068 interstitial reuses discovery opt-in)', () => {
  it('names the event and states read-only demo click-through', () => {
    const html = renderToStaticMarkup(
      createElement(DemoPreviewContinueButton, {
        eventSlug: 'ai-space-jam',
        eventName: 'AI Space Jam',
        nextPath: '/organizer/events/ai-space-jam/checkin',
      })
    );
    expect(html).toContain('data-demo-preview-continue="true"');
    expect(html).toContain('Continue to read-only demo');
    expect(html).toContain('AI Space Jam');
    expect(html).toContain('sample data only');
  });
});
