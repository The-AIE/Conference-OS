/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
