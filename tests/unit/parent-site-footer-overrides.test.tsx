/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ParentSiteFooter } from '@/components/parent-site-footer';

describe('ParentSiteFooter organizer overrides', () => {
  it('renders saved SITE footer columns and legal links', () => {
    const html = renderToStaticMarkup(
      <ParentSiteFooter
        isBroadside={false}
        columns={[
          { label: 'Company', children: [{ label: 'About us', href: '/about' }] },
          { label: 'Press kit', href: 'https://example.com/press', external: true },
        ]}
        legalLinks={[{ label: 'Privacy', href: '/privacy' }]}
      />,
    );
    expect(html).toContain('data-testid="site-footer-columns"');
    expect(html).toContain('Company');
    expect(html).toContain('href="/about"');
    expect(html).toMatch(/href="https:\/\/example\.com\/press"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    expect(html).toContain('data-testid="site-footer-legal"');
    expect(html).toContain('href="/privacy"');
  });

  it('renders only the product footer when no override is saved', () => {
    const html = renderToStaticMarkup(<ParentSiteFooter isBroadside />);
    expect(html).not.toContain('site-footer-columns');
    expect(html).not.toContain('site-footer-legal');
    expect(html).toContain('Powered by ConferenceOS');
  });

  it('renders the organization blurb and region line when set, and nothing when blank', () => {
    const set = renderToStaticMarkup(
      <ParentSiteFooter isBroadside={false} blurb="  A community for builders.  " regionLine="Durham, NC" />,
    );
    expect(set).toContain('data-testid="site-footer-blurb"');
    expect(set).toContain('A community for builders.');
    expect(set).toContain('data-testid="site-footer-region"');
    expect(set).toContain('Durham, NC');
    const blank = renderToStaticMarkup(<ParentSiteFooter isBroadside={false} blurb="   " regionLine={null} />);
    expect(blank).not.toContain('site-footer-blurb');
    expect(blank).not.toContain('site-footer-region');
  });
});
