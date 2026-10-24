/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveOrganizationIcons, withLegacySiteIcon } from '@/lib/site-favicon';
import { buildEventSegmentIcons } from '@/lib/event-favicon';

const DEFAULT_ICO_SHA256 = '80dbaf4c202c419fc038fbec8b27466a7bd9d3d112a7871e23c8c6ca8b55c07c';

describe('product favicon bytes', () => {
  it('serves the relocated generic favicon from public/icons', () => {
    const bytes = readFileSync(join(process.cwd(), 'public/icons/favicon-default.ico'));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(DEFAULT_ICO_SHA256);
    expect(statSync(join(process.cwd(), 'src/app/favicon.ico')).isDirectory()).toBe(true);
    expect(existsSync(join(process.cwd(), 'public/favicon.ico'))).toBe(false);
  });
});

describe('organization favicon selection', () => {
  it.each([
    ['https://example.org/icon.svg', 'https://example.org'],
    ['https://example.org/icon.svg', 'https://allthingsai.org'],
    ['https://example.org/icon.svg', null],
    [' /brand/example.svg ', 'https://acme.example'],
    ['https://cdn.example.org/mark.png', 'https://allthingsai.org'],
    ['http://cdn.example.org/mark.png', 'https://example.org'],
  ])('uses the tenant favicon %s for parent %s', (faviconUrl, parentSiteUrl) => {
    const url = faviconUrl.trim();
    expect(resolveOrganizationIcons({ faviconUrl, parentSiteUrl })).toEqual({
      kind: 'custom',
      icons: { icon: [{ url }], apple: [{ url }], shortcut: [{ url }] },
    });
  });

  it('does not expand one tenant URL into a multi-file kit', () => {
    const selected = resolveOrganizationIcons({
      faviconUrl: '/brand/example.svg',
      parentSiteUrl: 'https://allthingsai.org',
    });
    expect(selected.kind).toBe('custom');
    if (selected.kind !== 'custom') throw new Error('expected custom');
    expect(selected.icons.icon).toHaveLength(1);
    expect(selected.icons.apple).toEqual([{ url: '/brand/example.svg' }]);
    expect(selected.icons.shortcut).toEqual([{ url: '/brand/example.svg' }]);
  });

  it.each([
    null,
    '',
    '   ',
    'not-a-url',
    'javascript:alert(1)',
    '//example.org/icon.svg',
  ])('rejects unusable favicon %s for a configured parent and for none', (faviconUrl) => {
    for (const parentSiteUrl of ['https://allthingsai.org', 'https://example.org', null]) {
      expect(resolveOrganizationIcons({ faviconUrl, parentSiteUrl })).toEqual({ kind: 'none' });
    }
  });

  it('restores the generic metadata candidate without altering event-specific icons', () => {
    const event = buildEventSegmentIcons('example-conf');
    const icons = withLegacySiteIcon(event);
    expect(icons.icon[0]).toEqual({ url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' });
    expect(icons.icon.slice(1)).toEqual(event.icon);
    expect(icons.shortcut).toEqual(event.shortcut);
    expect(event.icon).toHaveLength(3);
  });
});
