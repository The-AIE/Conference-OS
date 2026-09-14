/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ org: vi.fn(), event: vi.fn(), cacheCalls: [] as unknown[][] }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown, key: unknown, options: unknown) => {
  mocks.cacheCalls.push([key, options]); return fn;
} }));
vi.mock('@/lib/organization', () => ({ getOrganization: mocks.org }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock('@/lib/theme', () => ({ THEME_FONTS: {} }));
vi.mock('@/lib/event-theme-css', () => ({ resolveEventThemeCss: vi.fn() }));
vi.mock('@/components/demo-discovery', () => ({ DemoOptInBanner: () => null, DemoRoleSelector: () => null }));
vi.mock('@/components/event-public-footer', () => ({ EventPublicFooter: () => null }));
vi.mock('@/lib/nav-items-query', () => ({ getEventFooterOverride: vi.fn() }));
vi.mock('@/lib/demo-mode-session-server', () => ({ readDemoSessionCookies: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logWarn: vi.fn() }));
vi.mock('@/lib/security-headers', () => ({ CSP_NONCE_HEADER: 'x-csp-nonce', sanitizeAndNonceCustomHeadScripts: vi.fn() }));
vi.mock('@/lib/event-access-server', () => ({ isEventAccessPath: vi.fn(), resolveEventAccessGate: vi.fn() }));
vi.mock('next/script', () => ({ default: () => null }));

import { generateMetadata } from '@/app/(public)/events/[eventSlug]/layout';
import { GET, dynamic } from '@/app/favicon.ico/route';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';

const official = { parentSiteUrl: 'https://allthingsai.org', faviconUrl: '/brand/allthingsai-favicon.svg', name: 'All Things AI' };
const args = { params: Promise.resolve({ eventSlug: 'all-things-ai-2027' }) };

beforeEach(() => {
  mocks.org.mockReset().mockResolvedValue(official);
  mocks.event.mockReset().mockResolvedValue({ visibility: 'PUBLIC' });
});

describe('actual event metadata', () => {
  it('selects the complete shared kit on ATA event segments', async () => {
    const meta = await generateMetadata(args);
    expect(meta.icons).toMatchObject({ icon: [
      { url: '/brand/atai-favicon-v1/favicon.ico' },
      { url: '/brand/atai-favicon-v1/favicon.svg' },
      { url: '/brand/atai-favicon-v1/favicon-32x32.png' },
      { url: '/brand/atai-favicon-v1/favicon-16x16.png' },
    ] });
    expect(meta.icons).not.toHaveProperty('shortcut');
    expect(mocks.event).toHaveBeenCalledWith({ where: { slug: 'all-things-ai-2027' }, select: { visibility: true } });
  });
  it('preserves private visibility independently of cached branding', async () => {
    mocks.event.mockResolvedValueOnce({ visibility: 'PRIVATE' }).mockResolvedValueOnce({ visibility: 'PUBLIC' });
    expect((await generateMetadata(args)).robots).toEqual({ index: false, follow: false });
    expect((await generateMetadata(args)).robots).toBeUndefined();
    expect(mocks.event).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    { ...official, parentSiteUrl: 'https://another-community.example' },
    { ...official, faviconUrl: 'https://cdn.example.org/custom.png' },
  ])('retains event-specific icons when no official ATA bundle applies', async (org) => {
    mocks.org.mockResolvedValue(org);
    const meta = await generateMetadata(args);
    expect(meta.icons).toMatchObject({
      icon: [
        { url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' },
        { url: '/events/all-things-ai-2027/icon/32' },
        { url: '/events/all-things-ai-2027/icon/192' },
        { url: '/events/all-things-ai-2027/icon/512' },
      ],
      shortcut: [{ url: '/events/all-things-ai-2027/icon/32' }],
    });
  });
  it('validates slug before any metadata lookup for ATA too', async () => {
    await expect(generateMetadata({ params: Promise.resolve({ eventSlug: '../bad' }) })).rejects.toThrow('invalid eventSlug');
    expect(mocks.org).not.toHaveBeenCalled(); expect(mocks.event).not.toHaveBeenCalled();
  });
  it('uses the existing invalidation tag and a fresh shared cache key', () => {
    expect(mocks.cacheCalls).toContainEqual([['organization-root-branding-v2'], { revalidate: 60, tags: ['organization-favicon'] }]);
  });
  it('degrades to empty branding on lookup failure', async () => {
    mocks.org.mockRejectedValue(new Error('database unavailable'));
    expect(await getCachedOrgRootBranding()).toMatchObject({ faviconUrl: null, name: null });
    expect((await generateMetadata(args)).icons).toHaveProperty('shortcut');
  });
});

describe('legacy ICO response', () => {
  it.each([
    [official, '4fdcf16c6e1da163440d4fa10e1670423b197eae9295765b726936414d21a2f2'],
    [null, '80dbaf4c202c419fc038fbec8b27466a7bd9d3d112a7871e23c8c6ca8b55c07c'],
    [{ ...official, faviconUrl: 'http://elsewhere.example/custom.ico' }, '80dbaf4c202c419fc038fbec8b27466a7bd9d3d112a7871e23c8c6ca8b55c07c'],
  ])('serves exact local bytes and never redirects (%j)', async (org, expected) => {
    mocks.org.mockResolvedValue(org);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/vnd.microsoft.icon');
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(response.headers.has('location')).toBe(false);
    expect(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')).toBe(expected);
    expect(dynamic).toBe('force-dynamic');
  });
});
