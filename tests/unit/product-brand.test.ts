/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { access } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONFERENCEOS_MARK_PATH,
  CONFERENCEOS_PRODUCT_NAME,
} from '../../src/lib/product-brand';

describe('product brand assets (#842)', () => {
  it('exports a site-relative ConferenceOS mark path under public/brand', () => {
    expect(CONFERENCEOS_MARK_PATH).toBe('/brand/conferenceos-mark.svg');
    expect(CONFERENCEOS_PRODUCT_NAME).toBe('ConferenceOS');
  });

  it('ships the mark file on disk for self-hosted use (admin + #834 fallback)', async () => {
    const filePath = path.join(
      process.cwd(),
      'public',
      ...CONFERENCEOS_MARK_PATH.replace(/^\//, '').split('/')
    );
    await expect(access(filePath)).resolves.toBeUndefined();
  });
});
