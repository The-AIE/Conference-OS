/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_STALE_MS,
  formatPresenceBanner,
  isPresenceFresh,
} from '@/lib/support/presence';

describe('support presence (#894)', () => {
  it('exports single-place constants', () => {
    expect(PRESENCE_HEARTBEAT_MS).toBe(20_000);
    expect(PRESENCE_STALE_MS).toBe(60_000);
  });

  it('isPresenceFresh honors 60s window', () => {
    const now = Date.now();
    expect(isPresenceFresh(new Date(now - 30_000), now)).toBe(true);
    expect(isPresenceFresh(new Date(now - 61_000), now)).toBe(false);
  });

  it('formatPresenceBanner prefers replying wording', () => {
    expect(formatPresenceBanner([])).toBeNull();
    expect(
      formatPresenceBanner([{ label: 'Alex', isReplying: false }]),
    ).toBe('Alex is viewing');
    expect(
      formatPresenceBanner([{ label: 'Alex', isReplying: true }]),
    ).toBe('Alex is replying…');
  });
});
