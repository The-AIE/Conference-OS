/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPEAKER_PACK_ITEMS,
  deliverableProgress,
} from '@/lib/crm/deliverables';

// deliverables.ts is server-only — import may pull prisma. If fail, pure helpers only.
// deliverableProgress and DEFAULT_SPEAKER_PACK_ITEMS are pure enough when module loads.

describe('crm deliverables (#895)', () => {
  it('progress counts RECEIVED and WAIVED as complete', () => {
    const p = deliverableProgress([
      { status: 'PENDING' },
      { status: 'RECEIVED' },
      { status: 'WAIVED' },
      { status: 'OVERDUE' },
    ]);
    expect(p.total).toBe(4);
    expect(p.complete).toBe(2);
    expect(p.label).toBe('2 of 4 complete');
  });

  it('speaker pack has ASSET and DECISION items (F-6 absorbed pack)', () => {
    expect(DEFAULT_SPEAKER_PACK_ITEMS.length).toBeGreaterThanOrEqual(3);
    expect(DEFAULT_SPEAKER_PACK_ITEMS.some((i) => i.kind === 'DECISION')).toBe(
      true,
    );
    expect(DEFAULT_SPEAKER_PACK_ITEMS.some((i) => i.name.includes('slides'))).toBe(
      true,
    );
  });
});
