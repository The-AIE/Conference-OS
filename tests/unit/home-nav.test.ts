/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Header composition guards for #676. Source-text assertions, matching the
 * convention in public-link-names.test.ts: these components are server/client
 * React that the jsdom component suites cannot currently render (`act is not a
 * function`), and the properties under test here are structural — what is
 * present, absent, and in what order — which source order captures faithfully.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

/**
 * Read a component with its comments stripped.
 *
 * These guards assert on what the header *renders*, so comments must not
 * count. Without this, a comment explaining that "Get the Edge" was removed
 * would itself fail the assertion that "Get the Edge" is gone — the guard
 * would forbid documenting its own reason for existing.
 */
function source(relativePath: string): string {
  const raw = readFileSync(join(root, relativePath), 'utf8');

  // Line-based on purpose. A multiline /* ... */ regex is easy to write and
  // easy to get wrong — an earlier attempt here paired delimiters across
  // unrelated blocks and silently ate real JSX, so the guards passed against
  // an empty string. Dropping whole comment lines cannot do that.
  let inBlock = false;
  return raw
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (inBlock) {
        if (t.endsWith('*/') || t.endsWith('*/}')) inBlock = false;
        return false;
      }
      const opensBlock = t.startsWith('/*') || t.startsWith('{/*');
      if (opensBlock && !(t.endsWith('*/') || t.endsWith('*/}'))) {
        inBlock = true;
        return false;
      }
      return !opensBlock && !t.startsWith('*') && !t.startsWith('//');
    })
    .join('\n');
}

const nav = () => source('src/components/home-nav.tsx');
const mobile = () => source('src/components/home-nav-mobile.tsx');
const auth = () => source('src/components/home-nav-auth.tsx');

/** Source offset of a marker, asserted to exist so ordering can't pass on -1. */
function offsetOf(haystack: string, needle: string): number {
  const at = haystack.indexOf(needle);
  expect(at, `expected to find ${needle}`).toBeGreaterThan(-1);
  return at;
}

describe('public site header composition (#676)', () => {
  it('carries no product attribution in the header', () => {
    // Attribution belongs in the footer (#646). In the header it consumed a
    // third of the bar on the AI Space Jam demo.
    expect(nav()).not.toContain('Powered by ConferenceOS');
    expect(nav()).not.toContain('AI-native, agent-run');
  });

  it('drops the Get the Edge CTA on both breakpoints', () => {
    // Desktop and mobile must agree; removing it from one is the bug this
    // guards against.
    expect(nav()).not.toContain('Get the Edge');
    expect(mobile()).not.toContain('Get the Edge');
  });

  it('drops the Speakers nav link without touching the route', () => {
    expect(nav()).not.toContain("label: 'Speakers'");
    expect(nav()).not.toContain("href: '/speakers'");
    // Events, News and About stay.
    expect(nav()).toContain("label: 'Events'");
    expect(nav()).toContain("label: 'News'");
    expect(nav()).toContain("label: 'About'");
    expect(nav()).toContain("href: '/about'");
    expect(nav()).not.toContain("href: '#about'");
  });

  it('no longer imports the retired ATA logo constant', () => {
    // Left dangling by the de-brand; an unused import is also a lint warning.
    expect(nav()).not.toContain('ATA_LOGO_URL');
  });

  it('places search above the primary nav', () => {
    const src = nav();
    expect(offsetOf(src, '<SearchForm')).toBeLessThan(
      offsetOf(src, 'aria-label="Primary"')
    );
  });

  it('still renders the site name as type when there is no logo', () => {
    // Removing the wordmark must not be able to yield a link with no visible
    // content for an organization that has not uploaded a logo.
    // Anchored on the fallback span's own class, not on `{siteName}` — that
    // also appears in the aria-label, which would make the order assertion
    // pass for the wrong reason.
    const src = nav();
    expect(src).toContain('{siteName}');
    expect(offsetOf(src, 'logoUrl ? (')).toBeLessThan(
      offsetOf(src, '<span className="text-lg font-bold')
    );
  });

  it('keeps an accessible name on the logo-only home link', () => {
    // With the visible wordmark gone in the logo case, the aria-label is the
    // only thing naming this link.
    expect(nav()).toContain('aria-label={`${siteName} — Home`}');
  });

  it('orders the signed-out auth links Sign Up then Log In', () => {
    const src = auth();
    expect(offsetOf(src, '/sign-up')).toBeLessThan(offsetOf(src, '/sign-in'));
  });

  it('keeps the pill on Sign Up and the plain link on Log In after the swap', () => {
    // The swap is positional only. If these ever diverge, the header grew two
    // pills or lost its primary action.
    const src = auth();
    expect(src).toContain('href="/sign-up" className={signupClass}');
    expect(src).toContain('href="/sign-in" className={loginClass}');
  });
});
