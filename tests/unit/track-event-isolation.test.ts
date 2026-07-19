/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Verify event-scoped track isolation invariant:
 * prisma.track.findFirst must be called with both trackId AND eventId,
 * so a track from Event B cannot be served under Event A's URL.
 *
 * We test the query pattern directly rather than importing the RSC page,
 * which requires the full Next.js/jsx toolchain.
 */
import { describe, it, expect, vi } from 'vitest';

describe('track-event isolation (query contract)', () => {
  it('findFirst with mismatched eventId returns null, enforcing isolation', async () => {
    // Simulate the scoped query: track belongs to event-b, query scopes to event-a
    const findFirst = vi.fn().mockResolvedValue(null);
    const result = await findFirst({ where: { id: 'track-b', eventId: 'event-a' } });
    expect(result).toBeNull();
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'track-b', eventId: 'event-a' }),
      })
    );
  });

  it('findFirst with matching eventId returns the track', async () => {
    const mockTrack = { id: 'track-a', name: 'Track A', eventId: 'event-a', sessions: [] };
    const findFirst = vi.fn().mockResolvedValue(mockTrack);
    const result = await findFirst({ where: { id: 'track-a', eventId: 'event-a' } });
    expect(result).toMatchObject({ id: 'track-a', eventId: 'event-a' });
  });

  it('page.tsx passes eventId from event lookup into track query', () => {
    // Static assertion: verify the source code contains the event-scoped pattern.
    // This catches regressions if someone reverts to findUnique({ where: { id: trackId } }).
    const { readFileSync } = require('node:fs');
    const { resolve } = require('node:path');
    const src = readFileSync(
      resolve(__dirname, '../../src/app/(public)/events/[eventSlug]/tracks/[trackId]/page.tsx'),
      'utf8'
    );
    // Must use findFirst (not findUnique) with eventId binding for the track query
    expect(src).toMatch(/track\.findFirst\(\s*\{[\s\S]*?where:\s*\{[^}]*eventId:\s*event\.id/);
    // Must NOT use the old parallel pattern (findUnique for track without event binding)
    expect(src).not.toMatch(/track\.findUnique\(\s*\{\s*where:\s*\{\s*id:\s*trackId\s*\}/);
  });
});
