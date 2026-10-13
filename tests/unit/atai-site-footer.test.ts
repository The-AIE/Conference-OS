/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => createElement('a', { href, className }, children),
}));

vi.mock('@/components/space-background', () => ({
  SpaceBackground: () => null,
}));

import { AtaiSiteFooter } from '@/components/atai-site-footer';
import type { NavEntry, NavLink } from '@/lib/nav-items';

function renderFooter(props?: Parameters<typeof AtaiSiteFooter>[0]): HTMLDivElement {
  const markup = renderToStaticMarkup(createElement(AtaiSiteFooter, props));
  const container = document.createElement('div');
  container.innerHTML = markup;
  return container;
}

const savedColumns: NavEntry[] = [
  {
    label: 'Custom',
    children: [
      { href: 'https://allthingsai.org/meetups', label: 'Meetups' },
      {
        href: 'https://www.linkedin.com/company/all-things-ai-live/',
        label: 'LinkedIn',
        external: true,
      },
    ],
  },
];

const savedLegal: NavLink[] = [
  { href: 'https://example.com/privacy', label: 'Custom privacy', external: true },
];

describe('AtaiSiteFooter (#2282)', () => {
  it('renders the built-in columns, blurb, region, legal bar, and fixed attribution', () => {
    const footer = renderFooter().querySelector('[data-testid="atai-site-footer"]') as HTMLElement;
    expect([...footer.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual([
      'Conference',
      'Community',
      'Connect',
    ]);
    expect(footer.textContent).toContain('The community that teaches AI and puts it to work.');
    expect(footer.textContent).toContain('North Carolina\u2019s Research Triangle');
    expect(footer.querySelector('a[href="https://allthingsai.org/privacy-policy"]')).not.toBeNull();
    const powered = footer.querySelector('a[href="https://conferenceos.io"]');
    expect(powered?.textContent).toContain('Powered by ConferenceOS');
    const meetups = footer.querySelector('a[href="https://allthingsai.org/meetups"]');
    expect(meetups?.getAttribute('target')).toBeNull();
    const linkedin = footer.querySelector(
      'a[href="https://www.linkedin.com/company/all-things-ai-live/"]'
    );
    expect(linkedin?.getAttribute('target')).toBe('_blank');
  });

  it('renders saved columns and legal links, and keeps the attribution fixed', () => {
    const footer = renderFooter({
      columns: savedColumns,
      legalLinks: savedLegal,
      blurb: 'Edited blurb',
      regionLine: 'Durham, NC',
    }).querySelector('[data-testid="atai-site-footer"]') as HTMLElement;

    expect([...footer.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual([
      'Custom',
    ]);
    expect(footer.textContent).not.toContain('Webinars');
    expect(footer.textContent).toContain('Edited blurb');
    expect(footer.textContent).toContain('Durham, NC');
    expect(footer.querySelector('a[href="https://allthingsai.org/privacy-policy"]')).toBeNull();
    const customLegal = footer.querySelector('a[href="https://example.com/privacy"]');
    expect(customLegal?.getAttribute('target')).toBe('_blank');
    const meetups = footer.querySelector('a[href="https://allthingsai.org/meetups"]');
    expect(meetups?.getAttribute('target')).toBeNull();
    expect(footer.querySelector('a[href="https://conferenceos.io"]')?.textContent).toContain(
      'Powered by ConferenceOS'
    );
  });

  it('treats an empty saved list as explicit and blank copy as the built-in fallback', () => {
    const footer = renderFooter({
      columns: [],
      legalLinks: [],
      blurb: '   ',
      regionLine: '',
    }).querySelector('[data-testid="atai-site-footer"]') as HTMLElement;

    expect(footer.querySelectorAll('h2')).toHaveLength(0);
    expect(footer.querySelector('a[href="https://allthingsai.org/privacy-policy"]')).toBeNull();
    expect(footer.textContent).toContain('The community that teaches AI and puts it to work.');
    expect(footer.textContent).toContain('North Carolina\u2019s Research Triangle');
    expect(footer.querySelector('a[href="https://conferenceos.io"]')).not.toBeNull();
  });
});
