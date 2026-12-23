/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Phone header budget at 360px. The row does not wrap. Search, help, sign-in,
 * and the menu keep their widths, so a shrink-0 160×32 logo (140px at h-7)
 * overflows the 328px content box. The logo link must be able to yield.
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ParentSiteBrandShell } from '@/components/parent-site-brand-bar';
import { parseSiteChrome, type SiteChromeConfig } from '@/lib/site-chrome-config';

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('react-dom');
  return { ...actual, preload: () => undefined };
});

const PHONE_VIEWPORT = 360;
const PHONE_CONTENT = PHONE_VIEWPORT - 32;
// text-sm "Sign in" is about 46px. 56px keeps the budget from under-counting the link.
const SIGN_IN_TEXT_PX = 56;

function brandChrome(): SiteChromeConfig {
  return parseSiteChrome({
    presentation: 'brand',
    header: { logo: { src: '/brand/mark.png', alt: 'Example', width: 160, height: 32 } },
    footer: { variant: 'brand', copyrightHolder: 'Example Org' },
  });
}

function classTokens(el: Element): Set<string> {
  return new Set((el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
}

function hiddenUntilLg(el: Element): boolean {
  const set = classTokens(el);
  if (!set.has('hidden')) return false;
  for (const token of set) {
    if (/^(sm|md):(block|flex|inline-flex|inline|grid)$/.test(token)) return false;
  }
  return true;
}

function horizontalMargin(set: Set<string>): number {
  let margin = 0;
  if (set.has('ml-1')) margin += 4;
  if (set.has('ml-3')) margin += 12;
  if (set.has('ml-4')) margin += 16;
  return margin;
}

function fixedMaxWidth(set: Set<string>): number | null {
  let cap: number | null = null;
  for (const token of set) {
    const vw = /^max-w-\[(\d+(?:\.\d+)?)vw\]$/.exec(token);
    const px = /^max-w-\[(\d+(?:\.\d+)?)px\]$/.exec(token);
    const rem = /^max-w-\[(\d+(?:\.\d+)?)rem\]$/.exec(token);
    const value = vw ? (PHONE_VIEWPORT * Number(vw[1])) / 100 : px ? Number(px[1]) : rem ? Number(rem[1]) * 16 : null;
    if (value != null) cap = cap == null ? value : Math.min(cap, value);
  }
  return cap;
}

function imageIntrinsic(img: Element): number {
  const set = classTokens(img);
  const width = Number(img.getAttribute('width'));
  const height = Number(img.getAttribute('height'));
  if (!width || !height) return 0;
  const renderedHeight = set.has('h-7') ? 28 : set.has('h-8') ? 32 : height;
  let rendered = (width / height) * renderedHeight;
  const cap = fixedMaxWidth(set);
  if (cap != null) rendered = Math.min(rendered, cap);
  return rendered;
}

function shrinksToZero(el: Element): boolean {
  const set = classTokens(el);
  if (set.has('shrink-0') || !set.has('min-w-0')) return false;
  const img = el.querySelector(':scope > img');
  if (!img) return el.querySelector('[class~="truncate"]') != null;
  const imgSet = classTokens(img);
  return imgSet.has('min-w-0') && imgSet.has('max-w-full');
}

function contentFloor(el: Element): number {
  if (el.tagName === 'IMG') return imageIntrinsic(el);
  if (shrinksToZero(el)) return 0;
  const set = classTokens(el);
  let own = 0;
  if (set.has('w-11') || set.has('min-w-11') || set.has('w-8') || set.has('min-w-8')) {
    own = set.has('w-8') || set.has('min-w-8') ? 32 : 44;
  }
  if (set.has('px-3')) own += 24;
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (set.has('whitespace-nowrap') && text.length > 0) own += text === 'Sign in' ? SIGN_IN_TEXT_PX : text.length * 8;
  let kids = 0;
  for (const child of Array.from(el.children)) {
    if (hiddenUntilLg(child)) continue;
    kids += horizontalMargin(classTokens(child)) + contentFloor(child);
  }
  return Math.max(own, kids);
}

function phoneRowMinWidth(row: Element): number {
  let total = 0;
  for (const child of Array.from(row.children)) {
    if (hiddenUntilLg(child)) continue;
    total += horizontalMargin(classTokens(child)) + contentFloor(child);
  }
  return total;
}

function renderPhoneRow(user: ReactNode): Element {
  const html = renderToStaticMarkup(
    createElement(ParentSiteBrandShell, {
      chrome: brandChrome(),
      homeHref: 'https://example.org',
      pathname: '/',
      menuOpen: false,
      menuControls: 'site-chrome-mobile-navigation',
      menuButtonRef: { current: null },
      onToggleMenu: () => undefined,
      onMenuKeyDown: () => undefined,
      onNavigate: () => undefined,
      showUpdatesCta: false,
      searchSlot: createElement(
        'div',
        { className: 'site-chrome-search ml-auto shrink-0 lg:ml-3', 'data-testid': 'search-toggle' },
        createElement('button', {
          type: 'button',
          className: 'inline-flex h-11 w-11 shrink-0 items-center justify-center',
        }),
      ),
      userSlot: user,
      helpSlot: createElement('button', {
        type: 'button',
        className: 'inline-flex min-h-11 min-w-11 items-center justify-center',
        'data-testid': 'help-button',
      }),
      eventBar: null,
      eventMobile: null,
      eventCta: null,
      menuPanelRef: () => undefined,
      menuScrollClass: '',
    }),
  );
  const host = document.createElement('div');
  host.innerHTML = html;
  const row = host.querySelector('[data-testid="site-chrome-top-row"]');
  if (!row) throw new Error('missing site-chrome-top-row');
  return row;
}

describe('brand phone header at 360px', () => {
  const layout = readFileSync(join(process.cwd(), 'src/app/(public)/public-layout-client.tsx'), 'utf8');
  const help = readFileSync(join(process.cwd(), 'src/components/contextual-help-panel.tsx'), 'utf8');

  it('keeps the signed-out row, including help, inside the content width', () => {
    expect(layout).toContain('className="site-chrome-search ml-auto shrink-0 lg:ml-3"');
    expect(layout).toContain('inline-flex h-11 w-11 shrink-0 items-center justify-center');
    expect(layout).toContain(
      'signInClassName="inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium whitespace-nowrap"',
    );
    expect(layout).toContain('helpSlot={<ContextualHelpPanel headerTone="light" iconOnly />}');
    expect(help).toContain('min-h-11 min-w-11');
    const row = renderPhoneRow(
      createElement(
        'a',
        {
          href: '/sign-in',
          className: 'inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium whitespace-nowrap',
        },
        'Sign in',
      ),
    );
    const logo = row.querySelector('[data-testid="site-chrome-logo"]');
    expect(logo?.className).toContain('min-w-0');
    expect(logo?.className ?? '').not.toContain('shrink-0');
    expect(logo?.querySelector('img')?.className).toContain('max-w-full');
    expect(row.querySelector('[data-testid="help-button"]')).not.toBeNull();
    expect(row.querySelector(':scope > button[aria-label="Open navigation menu"]')).not.toBeNull();
    expect(phoneRowMinWidth(row)).toBeLessThanOrEqual(PHONE_CONTENT);
  });

  it('keeps the signed-in row inside the content width', () => {
    const row = renderPhoneRow(
      createElement('button', { type: 'button', className: 'inline-flex h-11 w-11 shrink-0', 'aria-label': 'Account' }),
    );
    expect(row.querySelector('button[aria-label="Account"]')).not.toBeNull();
    expect(row.querySelector(':scope > button[aria-label="Open navigation menu"]')).not.toBeNull();
    expect(phoneRowMinWidth(row)).toBeLessThanOrEqual(PHONE_CONTENT);
  });
});
