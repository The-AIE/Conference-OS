/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * #1176: brightness-0/invert only works on transparent PNG/SVG artwork —
 * against an opaque JPEG (most real sponsor logos in practice) it turns
 * the whole rectangle into a solid white or black block. Sponsor logo
 * images must render full-color, untinted.
 */
describe('company marquee sponsor logo tint (#1176)', () => {
  it('company logo images never carry a monochrome tint filter', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/company-marquee.tsx'),
      'utf8'
    );
    // Strip comments first — the file's own doc comment names the retired
    // brightness-0/invert classes for historical context, which would
    // otherwise false-positive a raw string search against the prose.
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(codeOnly).not.toMatch(/brightness-0/);
    expect(codeOnly).not.toMatch(/\binvert\b/);
  });
});
