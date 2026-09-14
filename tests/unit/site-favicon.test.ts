/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveOrganizationIcons, withLegacySiteIcon } from '@/lib/site-favicon';
import { buildEventSegmentIcons } from '@/lib/event-favicon';

const official = { parentSiteUrl: 'https://allthingsai.org', faviconUrl: '/brand/allthingsai-favicon.svg' };

const stagingHashes = {
  'favicon.ico': '4fdcf16c6e1da163440d4fa10e1670423b197eae9295765b726936414d21a2f2',
  'favicon.svg': 'd9b790cde4a71943a3991d78152d162af139af51b95dea827a9c704a2c12ec31',
  'favicon-32x32.png': 'ceb41d0866942c7d970f647d53cdf41afba248dd08ed7b6e8c3745e598086170',
  'favicon-16x16.png': '7884335d60d86ed838f88b4f95c202cc78bac361585983df789ad4ee1b6d2b69',
  'apple-touch-icon.png': '85c88653e56230252ab6c992a619aee6b63623171b9f76b6f1b2f32cda4d2957',
};

describe('ATA favicon assets measured on staging (#2027)', () => {
  it.each(Object.entries(stagingHashes))('%s is byte-identical to staging', (name, expected) => {
    const bytes = readFileSync(join(process.cwd(), 'public/brand/atai-favicon-v1', name));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(expected);
  });
  it('relocates the former generic favicon without changing its bytes', () => {
    const bytes = readFileSync(join(process.cwd(), 'public/icons/favicon-default.ico'));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('80dbaf4c202c419fc038fbec8b27466a7bd9d3d112a7871e23c8c6ca8b55c07c');
    expect(statSync(join(process.cwd(), 'src/app/favicon.ico')).isDirectory()).toBe(true);
    expect(existsSync(join(process.cwd(), 'public/favicon.ico'))).toBe(false);
  });
});

describe('organization favicon selection', () => {
  it.each([
    '/brand/allthingsai-favicon.svg',
    ' /brand/allthingsai-favicon.svg?rev=2#icon ',
    'https://events.allthingsai.org/brand/allthingsai-favicon.svg',
    'https://staging.allthingsai.org/brand/allthingsai-favicon.svg',
    '/brand/atai-favicon-v1/favicon.svg',
    '/brand/atai-favicon-v1/favicon-32x32.png',
  ])('recognizes the owned static asset %s', (faviconUrl) => {
    const selected = resolveOrganizationIcons({ ...official, faviconUrl });
    expect(selected.kind).toBe('atai-bundle');
    if (selected.kind !== 'atai-bundle') throw new Error('Expected bundle');
    expect(selected.icons.icon).toHaveLength(4);
    expect(selected.icons.apple).toEqual([{ url: '/brand/atai-favicon-v1/apple-touch-icon.png', sizes: '180x180' }]);
    expect(selected.icons.shortcut).toBeUndefined();
    for (const icon of [...selected.icons.icon, ...selected.icons.apple]) {
      expect(existsSync(join(process.cwd(), 'public', icon.url))).toBe(true);
    }
  });
  it.each([
    'https://allthingsai.org.evil.example', 'https://events.allthingsai.org',
    'https://example.org', 'http://allthingsai.org', null,
  ])('preserves the existing setting for another parent %s', (parentSiteUrl) => {
    expect(resolveOrganizationIcons({ ...official, parentSiteUrl }).kind).toBe('custom');
  });
  it.each([
    'https://cdn.example.org/brand/allthingsai-favicon.svg',
    'http://events.allthingsai.org/brand/allthingsai-favicon.svg',
    'https://user:pass@events.allthingsai.org/brand/allthingsai-favicon.svg',
    '/uploads/custom-mark.svg',
  ])('does not replace custom artwork %s', (faviconUrl) => {
    expect(resolveOrganizationIcons({ ...official, faviconUrl })).toEqual({
      kind: 'custom', icons: { icon: [{ url: faviconUrl }], apple: [{ url: faviconUrl }], shortcut: [{ url: faviconUrl }] },
    });
  });
  it.each([null, '', 'not-a-url', 'javascript:alert(1)', '//example.org/icon.svg'])('rejects unusable favicon %s', (faviconUrl) => {
    expect(resolveOrganizationIcons({ ...official, faviconUrl })).toEqual({ kind: 'none' });
  });
  it('restores the generic metadata candidate without altering event-specific icons', () => {
    const event = buildEventSegmentIcons('different-conference');
    const icons = withLegacySiteIcon(event);
    expect(icons.icon[0]).toEqual({ url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' });
    expect(icons.icon.slice(1)).toEqual(event.icon);
    expect(icons.shortcut).toEqual(event.shortcut);
    expect(event.icon).toHaveLength(3);
  });
});
