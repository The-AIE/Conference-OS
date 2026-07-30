/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { generateCsatToken, isCsatScore } from '@/lib/support/csat';
import { resolveQueueWorkflowConfig } from '@/lib/support/workflow-config';

// generateCsatToken is in server-only module - import may pull server-only.
// If vitest fails, re-export pure helpers to core. Try first.

describe('CSAT core (#893)', () => {
  it('generateCsatToken is high-entropy (not cuid)', () => {
    const a = generateCsatToken();
    const b = generateCsatToken();
    expect(a).not.toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    // Deterministic shape check for randomBytes(32).toString('base64url'):
    // exactly 43 url-safe base64 chars. Catches any accidental swap to a
    // cuid/uuid generator without flaking on token content (the previous
    // startsWith('c') check failed on ~1/64 of valid random tokens).
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('isCsatScore accepts 1|2|3 only', () => {
    expect(isCsatScore(1)).toBe(true);
    expect(isCsatScore(2)).toBe(true);
    expect(isCsatScore(3)).toBe(true);
    expect(isCsatScore(0)).toBe(false);
    expect(isCsatScore(4)).toBe(false);
    expect(isCsatScore('3')).toBe(false);
  });

  it('csatEnabled defaults to false', () => {
    const resolved = resolveQueueWorkflowConfig({
      config: null,
      queueSlug: 'general',
    });
    expect(resolved.csatEnabled).toBe(false);
  });

  it('csatEnabled can be enabled per queue', () => {
    const resolved = resolveQueueWorkflowConfig({
      config: {
        queues: { sponsors: { csatEnabled: true } },
      },
      queueSlug: 'sponsors',
    });
    expect(resolved.csatEnabled).toBe(true);
  });
});
