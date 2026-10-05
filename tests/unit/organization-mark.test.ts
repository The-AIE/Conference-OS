/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import { resolveOrganizationMark } from '@/lib/organization-mark';

describe('resolveOrganizationMark (#1883)', () => {
  it('prefers a nonblank vector mark and trims it', () => {
    expect(
      resolveOrganizationMark({
        markSvgUrl: '  /brand/vector-mark.svg  ',
        logoUrl: '/brand/logo.png',
      }),
    ).toBe('/brand/vector-mark.svg');
  });

  it('falls back to the logo when the vector mark is blank', () => {
    expect(
      resolveOrganizationMark({
        markSvgUrl: ' \t ',
        logoUrl: ' https://cdn.example.com/logo.png ',
      }),
    ).toBe('https://cdn.example.com/logo.png');
  });

  it('returns null when both organization values are absent or blank', () => {
    expect(resolveOrganizationMark(null)).toBeNull();
    expect(resolveOrganizationMark(undefined)).toBeNull();
    expect(resolveOrganizationMark({})).toBeNull();
    expect(resolveOrganizationMark({ markSvgUrl: '', logoUrl: '  ' })).toBeNull();
  });
});
