/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function source(relativePath: string): string {
  return readFileSync(join(root, relativePath), 'utf8');
}

// The event landing module was split by section into a directory (#1330);
// its source is now the entry file plus every file under landing-sections/.
function landingSectionsSource(): string {
  const base = 'src/app/(public)/events/[eventSlug]/components';
  const parts = [source(`${base}/event-landing-sections.tsx`)];
  for (const f of readdirSync(join(root, base, 'landing-sections'))
    .filter((f) => f.endsWith('.tsx'))
    .sort()) {
    parts.push(source(`${base}/landing-sections/${f}`));
  }
  return parts.join('\n');
}

const headerModules = ['public-layout-client.tsx', 'public-standalone-header.tsx', 'public-layout-navigation.tsx', 'public-family-site-bar.tsx'];
function headerContract(overrides: Record<string, string> = {}) {
  const layout = headerModules.map((file) => overrides[file] ?? source(`src/app/(public)/${file}`)).join('\n');
  expect(layout).not.toContain(": '/events'}");
  expect(layout).not.toMatch(/href=["']\/events["']/);
  expect(layout).not.toContain('Powered by');
}

describe('public page accessible link names (#270)', () => {
  it('names icon-only links on the home page', () => {
    // #1846: the page renders from the section registry; the section markup
    // lives in homepage-renderers.tsx while page.tsx stays a thin shell.
    const home = source('src/app/(public)/page.tsx');
    const renderers = source('src/components/homepage-renderers.tsx');

    // Social links are icon-only, so each needs its own label. The old
    // partner-logo assertions were dropped when compiled-in conference branding was removed:
    // those links no longer exist, and the site name now comes from the
    // Organization record rather than being compiled in.
    expect(renderers).toContain('aria-label="LinkedIn"');
    expect(renderers).toContain('aria-label="YouTube"');
    expect(renderers).toContain('aria-label="X"');

    // WCAG 2.4.1: the homepage lives inside the (public) route group (#657),
    // so the skip link and #main-content are layout-owned. The page must NOT
    // add its own — that would duplicate the landmark and the id.
    // #1127: skip link / main live in the client shell.
    const layout = source('src/app/(public)/public-layout-client.tsx') +
      source('src/app/(public)/public-standalone-header.tsx');
    expect(layout).toContain('Skip to main content');
    expect(layout).toContain('id="main-content"');
    for (const file of [home, renderers]) {
      expect(file).not.toContain('id="main-content"');
      expect(file).not.toContain('Skip to main content');
    }
  });

  it('keeps the (public) layout header contract for site-level pages', () => {
    // Successor to the deleted home-nav.test.ts (#657): the (public) layout
    // owns the site header now, so its composition rules are guarded here.
    // #1127: header chrome is in public-layout-client.tsx.
    const layout = source('src/app/(public)/public-layout-client.tsx') +
      source('src/app/(public)/public-standalone-header.tsx');

    // Brand links to `/` on site-level pages — never `/events`, which 308s
    // back to `/` and would loop the primary nav affordance.
    expect(layout).toContain("href={eventSlug ? `/events/${eventSlug}` : '/'}");
    headerContract();

    // Site nav defaults to exactly News + About; Events IS the root page,
    // and the header carries no product attribution (that lives in the
    // footer). "Primary" / "Primary mobile" are the contract names the
    // responsive e2e gate expects on the org home.
    //
    // #832: the literal moved out of layout.tsx (a Client Component, which
    // cannot query the database) into `DEFAULT_SITE_HEADER_LINKS` in
    // `@/lib/nav-items` — the fallback `getSiteHeaderNav()` returns when no
    // organizer-configured rows exist. The layout now derives its site nav
    // from the brand payload's `siteNav` field instead of a local literal.
    const navItemsSource = source('src/lib/nav-items.ts');
    expect(navItemsSource).toContain(
      "export const DEFAULT_SITE_HEADER_LINKS: readonly NavLink[] = [\n" +
        "  { href: '/news', label: 'News' },\n" +
        "  { href: '/about', label: 'About' },\n" +
        '];'
    );
    expect(layout).toContain('currentBrand?.siteNav ?? DEFAULT_SITE_HEADER_LINKS');
    expect(layout).toContain('aria-label="Primary"');
    expect(layout).toContain('aria-label="Primary mobile"');
    expect(layout).toContain("'home-mobile-navigation'");

  });

  it.each(['public-layout-navigation.tsx', 'public-standalone-header.tsx'])('rejects forbidden brand href and attribution mutations in %s (#432)', (file) => {
    const original = source(`src/app/(public)/${file}`);
    for (const forbidden of ["href={eventSlug ? `/events/${eventSlug}` : '/events'}", 'href="/events"', 'Powered by']) {
      expect(() => headerContract({ [file]: `${original}\n${forbidden}` })).toThrow();
    }
  });

  it('keeps interactive modules client-only and style helpers hook-free (#432)', () => {
    for (const file of ['public-layout-navigation.tsx', 'public-standalone-header.tsx', 'use-public-mobile-menu.ts', 'public-family-site-bar.tsx']) {
      expect(source(`src/app/(public)/${file}`)).toMatch(/^['"]use client['"]/);
    }
    const styles = source('src/app/(public)/public-navigation-styles.ts');
    expect(styles).not.toMatch(/use client|\bimport\b|\brequire\s*\(/);
  });

  it('names event cards in the shared events directory', () => {
    // The listing moved from the /events page (now a 308 to /) into the
    // shared EventsDirectory component (#657).
    // #831: visible CTA is type-aware (Register/RSVP/View Event); the event
    // name must still reach the wrapping Link's accessible name.
    // #2037: do not set aria-label={actionLabel} — that replaced the card's
    // visible text (type chip, name, date, location, CTA) and failed WCAG
    // 2.5.3 Label in Name. Name comes from the Link's contents.
    const directory = source('src/components/events-directory.tsx');

    expect(directory).not.toContain('aria-label={actionLabel}');
    expect(directory).not.toMatch(
      /actionLabel\s*=\s*`\$\{primaryCta\}:\s*\$\{event\.name\}`/
    );
    expect(directory).toContain('{event.name}');
    expect(directory).toContain('{primaryCta}');
    expect(directory).toContain('eventCardPrimaryActionLabel');
  });
});

describe('configurable footer link rendering (#832)', () => {
  it('does not key rows by href alone because duplicate destinations are valid', () => {
    const renderers = source('src/components/homepage-renderers.tsx');
    expect(renderers).not.toContain('key={l.href}');
    expect(renderers).toContain('key={`${l.href}:${l.label}:${index}`}');
  });
});

describe('retired conference brands stay out of public surfaces', () => {
  /**
   * Comments are stripped before asserting. Several of these files carry an
   * honest provenance note about an earlier branded port. That documentation
   * is worth keeping. The guard is about what reaches the browser, not what
   * the source explains about its own past.
   */
  const shipped = (relativePath: string) =>
    source(relativePath)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  /**
   * The public surfaces a conference brand could plausibly come back through.
   * The homepage has been rebuilt several times by different hands; a guard is
   * cheaper than re-auditing it each time.
   */
  const PUBLIC_SURFACES = [
    'src/app/(public)/page.tsx',
    'src/app/(public)/events/page.tsx',
    // #1127: shell chrome moved to the client companion of the server layout.
    'src/app/(public)/public-layout-client.tsx',
    'src/app/(public)/public-standalone-header.tsx',
    'src/app/(public)/public-layout-navigation.tsx',
    'src/app/(public)/public-family-site-bar.tsx',
    'src/app/(public)/public-navigation-styles.ts',
    'src/app/(public)/use-public-mobile-menu.ts',
    // Site-page footer markup lives in this component, which the shell mounts.
    'src/components/parent-site-footer.tsx',
    'src/components/events-directory.tsx',
  ];

  const BANNED = [
    'All Things AI',
    'All Things Open',
    'The AIE Network',
    'allthingsai.org',
    'ATA_LOGO_URL',
  ];

  for (const file of PUBLIC_SURFACES) {
    it(`keeps conference-specific branding out of ${file}`, () => {
      const src = shipped(file);
      for (const banned of BANNED) {
        expect(src, `${file} should not ship "${banned}"`).not.toContain(banned);
      }
    });
  }

  it('attributes the platform in the footer, as a real link', () => {
    // The homepage moved into (public) (#657), so attribution renders once.
    // The site footer is ParentSiteFooter, which the public shell mounts.
    const footer = source('src/components/parent-site-footer.tsx');

    expect(footer).toContain('https://conferenceos.io');
    expect(footer).toContain('Powered by ConferenceOS');
  });

  it('falls back to the event name, not a conference logo, on bannerless cards', () => {
    // A conference wordmark used to fill this slot, branding every organizer's
    // bannerless event — and the demo — as one tenant. The listing lives
    // in the shared EventsDirectory now (#657).
    const directory = source('src/components/events-directory.tsx');

    expect(directory).not.toContain('ATA_LOGO_URL');
    expect(directory).toContain('eventCardFeatureImageUrl');
    expect(directory).toContain('featureImageUrl ?');
  });
});

describe('public event CTA labels (#271 / #720 / #322)', () => {
  it('uses availability-gated Get Tickets + Subscribe on the hero; Register stays a header CTA', () => {
    // #318 moved the configurable public-page sections (incl. the hero/primary
    // CTA) into event-landing-sections.tsx; page.tsx now delegates to it.
    // #322: Get Tickets + optional Submit a Talk (CFP-open only) + subscribe.
    // Type-aware register labels remain for non-hero bands (tickets section).
    const eventSections = landingSectionsSource();
    // #1127: Register CTA chrome is in the client shell.
    const layout = source('src/app/(public)/public-layout-client.tsx') +
      source('src/app/(public)/public-standalone-header.tsx');
    const nav = source('src/lib/public-event-nav.ts');

    expect(eventSections).toContain('Get Tickets');
    expect(eventSections).toContain('Subscribe to stay in the loop');
    expect(eventSections).toContain('NewsletterSignupForm');
    // #322: Submit a Talk is gated by shouldShowHeroSubmitTalkCta (cfpOpen).
    expect(eventSections).toContain('shouldShowHeroSubmitTalkCta');
    expect(eventSections).toContain('shouldShowHeroGetTicketsCta');
    expect(eventSections).toContain('Submit a Talk');
    // Socials moved out of the hero into EventPublicFooter.
    expect(eventSections).not.toMatch(
      /HeroSection[\s\S]*SocialIcon[\s\S]*function AboutSection/
    );
    // #1231: aria-label is dynamic (Register vs Buy tickets) via registerCtaAriaLabel.
    expect(layout).toContain('registerCtaAriaLabel');
    expect(layout).toContain('Register for this event');
    expect(layout).toContain('Buy tickets for this event');
    expect(nav).toContain("label: 'Participate'");
    expect(nav).toContain("label: 'Register'");
    expect(nav).not.toContain("label: 'Tickets'");
  });
});
