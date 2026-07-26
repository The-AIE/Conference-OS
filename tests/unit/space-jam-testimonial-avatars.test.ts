/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Guards that the AI Space Jam testimonials render the hand-directed painted
 * portraits / hand-designed sponsor logos we created — not DiceBear robots.
 *
 * The seed calls main() on import (live Prisma), so we assert against the file
 * source rather than importing it, matching the readFileSync convention used by
 * other seed-facing unit tests in this suite.
 */
import { existsSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const SEED = join(ROOT, 'scripts', 'seed-ai-space-jam-testimonials.ts');
const src = readFileSync(SEED, 'utf8');

/** Every `asset: '...'` value declared on a testimonial. */
const assets = [...src.matchAll(/asset:\s*'([^']+)'/g)].map((m) => m[1]);

/** Count of testimonial objects (each opens with authorName). */
const testimonialCount = [...src.matchAll(/authorName:\s*'/g)].length;

describe('AI Space Jam testimonial avatars', () => {
  it('assigns an asset to every testimonial', () => {
    expect(testimonialCount).toBeGreaterThan(0);
    expect(assets).toHaveLength(testimonialCount);
  });

  it('never points a testimonial asset at DiceBear', () => {
    for (const a of assets) {
      expect(a).not.toContain('dicebear');
    }
  });

  it('uses only committed local painted portraits or sponsor logos', () => {
    for (const a of assets) {
      expect(a).toMatch(
        /^\/(avatars|sponsors)\/space-jam\/[a-z0-9-]+\.(webp|svg)$/,
      );
    }
  });

  it('resolves every asset to a file under public/', () => {
    for (const a of assets) {
      const onDisk = join(ROOT, 'public', a.replace(/^\//, ''));
      expect(existsSync(onDisk), `missing asset file: ${a}`).toBe(true);
    }
  });

  it('wires avatarUrl (and any media poster) to the asset, not DiceBear', () => {
    expect(src).toContain('avatarUrl: t.asset ?? avatar(t.authorName)');
    expect(src).toContain('mediaUrl: t.asset ?? avatar(t.authorName)');
    // DiceBear survives only as the fallback helper, referenced at most by the
    // two ?? guards above — never called unconditionally on a seeded row.
    expect(src).not.toMatch(/avatarUrl:\s*avatar\(/);
  });
});
