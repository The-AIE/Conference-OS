/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const DEFAULT_ICO_SHA256 = '80dbaf4c202c419fc038fbec8b27466a7bd9d3d112a7871e23c8c6ca8b55c07c';
const RETIRED_BUNDLE_ICO_SHA256 = '4fdcf16c6e1da163440d4fa10e1670423b197eae9295765b726936414d21a2f2';

const mocks = vi.hoisted(() => ({
  org: vi.fn(),
  event: vi.fn(),
  cacheCalls: [] as unknown[][],
  readFile: vi.fn(),
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('node:fs/promises');
  const readFile = actual.readFile as (...args: unknown[]) => Promise<Uint8Array>;
  mocks.readFile.mockImplementation((...args: unknown[]) => readFile(...args));
  return { ...actual, readFile: mocks.readFile };
});
vi.mock('next/cache', () => ({
  unstable_cache: (fn: unknown, key: unknown, options: unknown) => {
    mocks.cacheCalls.push([key, options]);
    return fn;
  },
}));
vi.mock('next/headers', () => ({ headers: async () => ({ get: () => null }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/events/demo',
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock('next/script', () => ({ default: () => null }));
vi.mock('@/lib/organization', () => ({ getOrganization: mocks.org }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock('@/lib/theme', () => ({ THEME_FONTS: {} }));
vi.mock('@/lib/event-theme-css', () => ({
  resolveEventThemeCss: vi.fn(() => ({ css: '', fontKey: 'geist' })),
}));
vi.mock('@/components/demo-discovery', () => ({
  DemoOptInBanner: () => null,
  DemoRoleSelector: () => null,
}));
vi.mock('@/components/event-public-footer', () => {
  // The factory is hoisted above imports, so React comes from require.
  const react = require('react') as {
    createElement: (type: string, props: Record<string, string>, child: string) => unknown;
  };
  return {
    EventPublicFooter: (props: { eventName?: string; eventSlug?: string }) =>
      react.createElement(
        'footer',
        {
          'data-testid': 'event-public-footer',
          'data-event-slug': props.eventSlug ?? '',
        },
        props.eventName ?? '',
      ),
  };
});
vi.mock('@/lib/nav-items-query', () => ({
  getEventFooterOverride: vi.fn(async () => [{ label: 'Event only', href: '/event-only' }]),
  getSiteFooterOverride: vi.fn(async () => null),
  getSiteFooterLegalOverride: vi.fn(async () => null),
}));
vi.mock('@/lib/demo-mode-session-server', () => ({ readDemoSessionCookies: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logWarn: vi.fn() }));
vi.mock('@/lib/security-headers', () => ({
  CSP_NONCE_HEADER: 'x-csp-nonce',
  sanitizeAndNonceCustomHeadScripts: vi.fn(),
}));
vi.mock('@/lib/event-access-server', () => ({
  isEventAccessPath: vi.fn(async () => false),
  resolveEventAccessGate: vi.fn(async () => ({ allowed: true })),
}));

import EventPublicLayout, { generateMetadata } from '@/app/(public)/events/[eventSlug]/layout';
import { GET, dynamic } from '@/app/favicon.ico/route';
import { getEventFooterOverride } from '@/lib/nav-items-query';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';

const args = { params: Promise.resolve({ eventSlug: 'example-conf' }) };

function eventRow(name = 'Example Conf') {
  return {
    id: 'evt_example',
    name,
    logoUrl: null,
    xHandle: null,
    linkedinUrl: null,
    websiteUrl: null,
    demoMode: false,
    visibility: 'PUBLIC',
    accessPasswordHash: null,
    themePrimaryColor: null,
    themeAccentColor: null,
    themeDarkBg: null,
    themeFont: null,
    themeButtonStyle: null,
    features: null,
    gaMeasurementId: null,
    metaPixelId: null,
    linkedinPartnerId: null,
    customHeadScripts: null,
    pageConfig: { logoUrl: null },
  };
}

beforeEach(() => {
  mocks.org.mockReset().mockResolvedValue({
    parentSiteUrl: 'https://example.org',
    faviconUrl: 'https://example.org/icon.svg',
    name: 'Example Conf',
  });
  mocks.event.mockReset().mockResolvedValue({ visibility: 'PUBLIC' });
});

describe('actual event metadata', () => {
  it('emits per-event icons and the legacy shortcut without reading the parent', async () => {
    mocks.org.mockResolvedValue({
      parentSiteUrl: 'https://acme.example',
      faviconUrl: '/brand/example-favicon.svg',
      name: 'Example Conf',
    });
    const meta = await generateMetadata(args);
    expect(meta.icons).toMatchObject({
      icon: [
        { url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' },
        { url: '/events/example-conf/icon/32' },
        { url: '/events/example-conf/icon/192' },
        { url: '/events/example-conf/icon/512' },
      ],
      shortcut: [{ url: '/events/example-conf/icon/32' }],
    });
    expect(mocks.org).not.toHaveBeenCalled();
    expect(mocks.event).toHaveBeenCalledWith({
      where: { slug: 'example-conf' },
      select: { visibility: true },
    });
  });

  it('preserves private visibility independently of cached branding', async () => {
    mocks.event.mockResolvedValueOnce({ visibility: 'PRIVATE' }).mockResolvedValueOnce({ visibility: 'PUBLIC' });
    expect((await generateMetadata(args)).robots).toEqual({ index: false, follow: false });
    expect((await generateMetadata(args)).robots).toBeUndefined();
    expect(mocks.event).toHaveBeenCalledTimes(2);
    expect(mocks.org).not.toHaveBeenCalled();
  });

  it('validates the slug before any metadata lookup', async () => {
    await expect(generateMetadata({ params: Promise.resolve({ eventSlug: '../bad' }) })).rejects.toThrow(
      'invalid eventSlug',
    );
    expect(mocks.org).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
  });

  it('uses the existing invalidation tag and a fresh shared cache key', () => {
    expect(mocks.cacheCalls).toContainEqual([
      ['organization-root-branding-v3'],
      { revalidate: 60, tags: ['organization-favicon'] },
    ]);
  });

  it('degrades to empty branding on lookup failure and still emits event icons', async () => {
    mocks.org.mockRejectedValue(new Error('database unavailable'));
    expect(await getCachedOrgRootBranding()).toMatchObject({ faviconUrl: null, name: null });
    expect((await generateMetadata(args)).icons).toHaveProperty('shortcut');
  });
});

describe('event layout footer', () => {
  async function renderLayout(children: ReactNode = 'page') {
    const element = await EventPublicLayout({
      children,
      params: Promise.resolve({ eventSlug: 'example-conf' }),
    });
    return renderToStaticMarkup(element);
  }

  it.each([
    { parentSiteUrl: 'https://acme.example', name: 'Example Conf' },
    { parentSiteUrl: 'https://acme.example', name: 'Acme Events' },
  ])('renders the event footer for parent $parentSiteUrl', async (org) => {
    mocks.org.mockResolvedValue(org);
    mocks.event.mockResolvedValue(eventRow('Example Conf'));
    const html = await renderLayout();
    expect(html).toContain('data-testid="event-public-footer"');
    expect(html).toContain('data-event-slug="example-conf"');
    expect(html).toContain('Example Conf');
    expect(html).not.toContain('Produced by');
    expect(html).not.toContain('data-testid="public-footer"');
  });

  it('renders the install footer on event pages when the chrome file says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'event-footer-chrome-'));
    const path = join(dir, 'chrome.json');
    writeFileSync(
      path,
      JSON.stringify({
        presentation: 'brand',
        footer: {
          variant: 'brand',
          useOnEventPages: true,
          copyrightHolder: 'Install Holder',
          defaultColumns: [{ label: 'Visit', children: [{ label: 'Calendar', href: '/calendar' }] }],
        },
      }),
    );
    const previous = process.env.SITE_CHROME_CONFIG;
    process.env.SITE_CHROME_CONFIG = path;
    vi.mocked(getEventFooterOverride).mockClear();
    try {
      mocks.org.mockResolvedValue({
        parentSiteUrl: 'https://acme.example',
        name: 'Example Conf',
        faviconUrl: null,
        blurb: null,
        location: null,
      });
      mocks.event.mockResolvedValue(eventRow('Example Conf'));
      const html = await renderLayout();
      expect(html).toContain('data-testid="public-footer"');
      expect(html).toContain('data-footer-variant="brand"');
      expect(html).toContain('Install Holder');
      expect(html).toContain('Calendar');
      expect(html).not.toContain('data-testid="event-public-footer"');
      expect(html).not.toContain('Event only');
      expect(getEventFooterOverride).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.SITE_CHROME_CONFIG;
      else process.env.SITE_CHROME_CONFIG = previous;
    }
  });

  it('renders no event footer when the event cannot be resolved', async () => {
    mocks.event.mockResolvedValue(null);
    const html = await renderLayout('missing');
    expect(html).toContain('missing');
    expect(html).not.toContain('event-public-footer');
    expect(html).not.toContain('Produced by');
  });
});

describe('legacy ICO response', () => {
  it('serves the product ICO and does not consult organization branding', async () => {
    mocks.org.mockResolvedValue({
      parentSiteUrl: 'https://acme.example',
      faviconUrl: '/brand/example-favicon.svg',
      name: 'Example Conf',
    });
    const response = await GET();
    const hash = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/vnd.microsoft.icon');
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(response.headers.has('location')).toBe(false);
    expect(hash).toBe(DEFAULT_ICO_SHA256);
    expect(hash).not.toBe(RETIRED_BUNDLE_ICO_SHA256);
    expect(dynamic).toBe('force-dynamic');
    expect(mocks.org).not.toHaveBeenCalled();
  });

  it('rejects when the product ICO cannot be read', async () => {
    mocks.readFile.mockRejectedValueOnce(new Error('ENOENT'));
    await expect(GET()).rejects.toThrow('ENOENT');
  });
});
