/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';

import {
  shouldRenderComposedFeaturedEvent,
  type FeaturedEventCompositionInput,
} from '@/lib/featured-event-composition';

const BASE: FeaturedEventCompositionInput = Object.freeze({
  adopted: true,
  featuredEventId: 'event-1',
  eventId: 'event-1',
  demoRole: null,
});

describe('shouldRenderComposedFeaturedEvent (#1973)', () => {
  it('composes the featured event of an adopted registry', () => {
    expect(shouldRenderComposedFeaturedEvent(BASE)).toBe(true);
  });

  it('never composes when the registry is the zero-row default', () => {
    expect(shouldRenderComposedFeaturedEvent({ ...BASE, adopted: false })).toBe(false);
  });

  it('never composes a non-featured event', () => {
    expect(
      shouldRenderComposedFeaturedEvent({ ...BASE, eventId: 'event-2' }),
    ).toBe(false);
  });

  it('never composes when no event is featured', () => {
    expect(
      shouldRenderComposedFeaturedEvent({ ...BASE, featuredEventId: null }),
    ).toBe(false);
  });

  it('never composes a demo-role projection', () => {
    expect(
      shouldRenderComposedFeaturedEvent({ ...BASE, demoRole: 'attendee' }),
    ).toBe(false);
  });

  it('mutation: every gate is load-bearing (no single gate is redundant)', () => {
    const gates: Array<[string, Partial<FeaturedEventCompositionInput>]> = [
      ['adopted', { adopted: false }],
      ['featured match', { featuredEventId: 'event-9' }],
      ['demo', { demoRole: 'sponsor' }],
    ];
    for (const [name, override] of gates) {
      expect(
        shouldRenderComposedFeaturedEvent({ ...BASE, ...override }),
        `gate "${name}" must be able to refuse on its own`,
      ).toBe(false);
    }
  });
});
