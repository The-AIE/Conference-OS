/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) =>
    createElement('a', { href, className }, children),
}));

import { SiteAnnouncementBanner } from '@/components/site-announcement-banner';
import { EMPTY_SITE_ANNOUNCEMENT, type SiteAnnouncementView } from '@/lib/site-announcement';

function render(over: Partial<SiteAnnouncementView>): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    createElement(SiteAnnouncementBanner, { announcement: { ...EMPTY_SITE_ANNOUNCEMENT, enabled: true, ...over } })
  );
  return container.querySelector('[data-testid="site-announcement"]') as HTMLElement;
}

describe('SiteAnnouncementBanner', () => {
  it('renders text parts in order with preset colors, as a labeled region', () => {
    const el = render({ headline: 'Example Conf 2027', message: 'Keep up to date', detail: 'April 18–20, 2027, Example City, NC' });
    expect(el.getAttribute('role')).toBe('region');
    expect(el.getAttribute('aria-label')).toBe('Announcement');
    expect(el.style.backgroundColor).toBe('rgb(239, 139, 57)');
    expect(el.style.color).toBe('rgb(15, 23, 42)');
    expect(el.textContent).toBe('Example Conf 2027 · Keep up to date · April 18–20, 2027, Example City, NC');
    expect(el.querySelector('a')).toBeNull();
  });

  it('makes the whole strip a same-tab link for a local path', () => {
    const el = render({ headline: 'Hi', linkLabel: 'Get updates', linkHref: '/events/x' });
    const a = el.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('/events/x');
    expect(a.getAttribute('target')).toBeNull();
    expect(a.textContent).toContain('Get updates →');
  });

  it('opens an external link in a new tab with noopener', () => {
    const a = render({ headline: 'Hi', linkLabel: 'Read', linkHref: 'https://example.com' }).querySelector('a')!;
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('honors alignment and custom colors', () => {
    const el = render({ headline: 'Hi', align: 'LEFT', preset: 'CUSTOM', backgroundColor: '#000000', textColor: '#FFFFFF' });
    expect(el.style.backgroundColor).toBe('rgb(0, 0, 0)');
    expect(el.querySelector('p')!.className).toContain('text-left');
  });

  it('wraps long organizer text on narrow screens instead of widening the page', () => {
    const el = render({
      headline: 'H'.repeat(80),
      message: 'm'.repeat(200),
      detail: 'd'.repeat(80),
      linkLabel: 'l'.repeat(40),
      linkHref: '/events/example-conf-2027',
    });
    const a = el.querySelector('a')!;
    expect(a.className).toContain('[overflow-wrap:anywhere]');
    // No breakpoint may force a single line: that would overflow at 640px.
    for (const node of [el, ...el.querySelectorAll('*')]) {
      expect(node.getAttribute('class') ?? '').not.toMatch(/whitespace-nowrap|text-nowrap/);
    }
  });
});
