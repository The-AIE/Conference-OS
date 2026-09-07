/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_SPEAKER_BLURB_LENGTH,
  normalizeSpeakerBlurb,
} from '@/lib/speaker-blurb';

describe('speaker blurb input contract (#1848)', () => {
  it('preserves nonblank organizer copy verbatim', () => {
    const copy = '  Builds useful agents, not hype.  ';

    expect(normalizeSpeakerBlurb(copy)).toBe(copy);
  });

  it.each([undefined, null, '', '   ', '\t'])('maps blank absence %j to null', (value) => {
    expect(normalizeSpeakerBlurb(value)).toBeNull();
  });

  it('accepts the exact cap and rejects content beyond it', () => {
    expect(normalizeSpeakerBlurb('x'.repeat(MAX_SPEAKER_BLURB_LENGTH))).toHaveLength(
      MAX_SPEAKER_BLURB_LENGTH
    );
    expect(() =>
      normalizeSpeakerBlurb('x'.repeat(MAX_SPEAKER_BLURB_LENGTH + 1))
    ).toThrow(`at most ${MAX_SPEAKER_BLURB_LENGTH} characters`);
  });

  it.each([
    ['newline', 'first line\nsecond line'],
    ['carriage return', 'first line\rsecond line'],
    ['Unicode line separator', 'first line\u2028second line'],
    ['Unicode paragraph separator', 'first line\u2029second line'],
    ['embedded tab', 'first\tsecond'],
    ['null control', 'first\u0000second'],
    ['object', { text: 'not a scalar' }],
    ['number', 42],
  ])('rejects malformed %s input', (_name, value) => {
    expect(() => normalizeSpeakerBlurb(value)).toThrow('one line');
  });
});
