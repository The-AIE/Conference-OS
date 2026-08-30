/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  isEventWorkspacePath,
  isSiteAdminWorkspacePath,
  isSiteNavItemActive,
  SITE_ADMIN_NAV,
} from '../../src/lib/admin-site-nav';

describe('sitewide admin nav (#274)', () => {
  it('exposes Events, Venues, Reviews, Bug reports, Health, Compliance, API Docs, and Site Admin in order', () => {
    expect(SITE_ADMIN_NAV.map((item) => item.label)).toEqual([
      'Events',
      'Venues',
      'Reviews',
      'Bug reports',
      'Health',
      'Compliance',
      'API Docs',
      'Site Admin',
    ]);
    expect(SITE_ADMIN_NAV.map((item) => item.href)).toEqual([
      '/organizer/events',
      '/organizer/venues',
      '/organizer/reviews',
      '/organizer/bug-reports',
      '/organizer/health',
      '/organizer/compliance/data-requests',
      '/organizer/docs',
      '/organizer/admin',
    ]);
  });

  it('marks prefix-matched sections active', () => {
    const events = SITE_ADMIN_NAV[0];
    const reviews = SITE_ADMIN_NAV[2];
    const bugReports = SITE_ADMIN_NAV[3];
    const health = SITE_ADMIN_NAV[4];
    const compliance = SITE_ADMIN_NAV[5];
    const admin = SITE_ADMIN_NAV[7];
    expect(isSiteNavItemActive('/organizer/events', events)).toBe(true);
    expect(isSiteNavItemActive('/organizer/events/demo/schedule', events)).toBe(true);
    expect(isSiteNavItemActive('/organizer/venues', events)).toBe(false);
    expect(isSiteNavItemActive('/organizer/reviews', reviews)).toBe(true);
    expect(isSiteNavItemActive('/organizer/bug-reports', bugReports)).toBe(true);
    expect(isSiteNavItemActive('/organizer/health', health)).toBe(true);
    expect(
      isSiteNavItemActive('/organizer/compliance/data-requests', compliance)
    ).toBe(true);
    expect(isSiteNavItemActive('/organizer/admin', admin)).toBe(true);
    expect(isSiteNavItemActive('/organizer/admin/users', admin)).toBe(true);
    expect(isSiteNavItemActive('/organizer/docs', admin)).toBe(false);
  });

  it('detects event workspace paths without treating list/new as workspace', () => {
    expect(isEventWorkspacePath('/organizer/events')).toBe(false);
    expect(isEventWorkspacePath('/organizer/events/')).toBe(false);
    expect(isEventWorkspacePath('/organizer/events/new')).toBe(false);
    expect(isEventWorkspacePath('/organizer/events/demo')).toBe(true);
    expect(isEventWorkspacePath('/organizer/events/demo/schedule')).toBe(true);
    expect(isEventWorkspacePath('/organizer/venues')).toBe(false);
    expect(isEventWorkspacePath('/organizer/admin')).toBe(false);
  });

  it('detects Site Admin workspace paths so the nested sidebar can sit flush (#1729)', () => {
    expect(isSiteAdminWorkspacePath('/organizer/admin')).toBe(true);
    expect(isSiteAdminWorkspacePath('/organizer/admin/')).toBe(true);
    expect(isSiteAdminWorkspacePath('/organizer/admin/karma')).toBe(true);
    expect(isSiteAdminWorkspacePath('/organizer/admin/updates')).toBe(true);
    expect(isSiteAdminWorkspacePath('/organizer/events')).toBe(false);
    expect(isSiteAdminWorkspacePath('/organizer/organization')).toBe(false);
    expect(isSiteAdminWorkspacePath('/organizer/venues')).toBe(false);
  });

  it('keeps the horizontal top-nav chrome in admin-layout-client', async () => {
    const layoutSource = await readFile('src/app/(admin)/admin-layout-client.tsx', 'utf8');
    expect(layoutSource).toContain("aria-label=\"Site administration\"");
    expect(layoutSource).toContain('SITE_ADMIN_NAV');
    expect(layoutSource).toContain('ConditionalUserButton');
    // Sitewide chrome is a top header, not the old left sidebar shell.
    expect(layoutSource).not.toContain('fixed inset-y-0 left-0 z-40 w-64');
  });

  /**
   * #654 — admin header must not pack brand, eight nav items, search, the
   * workspace label, help and the avatar into a single flex row. Source
   * contracts keep the two-row split and the relocated context label from
   * regressing without needing a live screenshot suite.
   */
  it('splits identity/utilities from the site nav so items never share one crowded row (#654)', async () => {
    const layoutSource = await readFile('src/app/(admin)/admin-layout-client.tsx', 'utf8');

    // Two-row structure: utilities (search/help/avatar) live above the nav.
    expect(layoutSource).toMatch(/Row 1 — identity and utilities/);
    expect(layoutSource).toMatch(/Row 2 — the nav/);

    // Context label sits with the brand, not between search and help.
    // #842: brand is the ConferenceOS mark asset, not set type "Conference OS".
    const brandIdx = layoutSource.indexOf('CONFERENCEOS_MARK_PATH');
    const contextIdx = layoutSource.indexOf("inEventWorkspace ? 'Event workspace' : 'Site admin'");
    const searchIdx = layoutSource.indexOf('<SearchForm');
    const helpIdx = layoutSource.indexOf('<ContextualHelpPanel');
    expect(brandIdx).toBeGreaterThan(-1);
    expect(contextIdx).toBeGreaterThan(brandIdx);
    expect(searchIdx).toBeGreaterThan(contextIdx);
    expect(helpIdx).toBeGreaterThan(searchIdx);

    // Nav gets the a11y overflow contract (mirrors the public header).
    expect(layoutSource).toMatch(
      /className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain/
    );

    // Behaviour preserved: ⌘K search focus, active nav, mobile panel.
    expect(layoutSource).toContain('enableShortcut');
    expect(layoutSource).toContain("aria-current={active ? 'page' : undefined}");
    expect(layoutSource).toContain('id="sitewide-admin-nav-mobile"');
  });

  /**
   * #842 — Site Admin chrome uses the committed ConferenceOS product mark
   * (not set-type "Conference OS"), keeps the SITE ADMIN context label, and
   * names the home link for assistive tech.
   */
  it('renders the ConferenceOS product mark in the admin header (#842)', async () => {
    const layoutSource = await readFile('src/app/(admin)/admin-layout-client.tsx', 'utf8');
    const brandSource = await readFile('src/lib/product-brand.ts', 'utf8');
    const markAsset = await readFile('public/brand/conferenceos-mark.svg', 'utf8');

    expect(brandSource).toContain("CONFERENCEOS_MARK_PATH = '/brand/conferenceos-mark.svg'");
    expect(layoutSource).toContain('CONFERENCEOS_MARK_PATH');
    expect(layoutSource).toContain('CONFERENCEOS_PRODUCT_NAME');
    expect(layoutSource).toMatch(/aria-label=\{`\$\{CONFERENCEOS_PRODUCT_NAME\} home`\}/);
    // Plain text product name must not return as the header lockup.
    expect(layoutSource).not.toMatch(/>\s*Conference OS\s*</);
    // Context label remains (SITE ADMIN / Event workspace).
    expect(layoutSource).toContain("inEventWorkspace ? 'Event workspace' : 'Site admin'");

    // Asset is a self-hosted transparent SVG mark legible on dark chrome.
    expect(markAsset).toContain('aria-label="ConferenceOS"');
    expect(markAsset).toContain('#2e1065');
    expect(markAsset).toContain('fill="none"');
  });
});
