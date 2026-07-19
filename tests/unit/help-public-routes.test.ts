/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Verify /help and /dashboard/help appear in the middleware PUBLIC_ROUTE_PATTERNS
 * so signed-out users reach these pages without Clerk interception.
 *
 * We read the source as text rather than importing it — middleware.ts has
 * Next.js edge-runtime imports that are incompatible with the Vitest Node env.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const middlewareSrc = readFileSync(
  resolve(__dirname, '../../src/middleware.ts'),
  'utf8',
);

describe('Help routes public allowlist (middleware source check)', () => {
  it('includes "/help" in PUBLIC_ROUTE_PATTERNS', () => {
    expect(middlewareSrc).toMatch(/PUBLIC_ROUTE_PATTERNS\s*=\s*\[[\s\S]*?["'\/]\/help["']/);
  });

  it('includes "/dashboard/help" in PUBLIC_ROUTE_PATTERNS', () => {
    expect(middlewareSrc).toMatch(/PUBLIC_ROUTE_PATTERNS\s*=\s*\[[\s\S]*?["']\/dashboard\/help["']/);
  });
});
