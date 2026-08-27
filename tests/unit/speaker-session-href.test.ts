/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  speakerProfileHref,
  speakerSessionHref,
} from '@/lib/speaker-session-href';

function source(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

describe('speakerSessionHref (#833)', () => {
  it('builds the schedule deep-link used by speaker cards', () => {
    expect(speakerSessionHref('ai-space-jam', 'sess_abc')).toBe(
      '/events/ai-space-jam/schedule#session-sess_abc',
    );
  });

  it('builds the event-scoped speaker profile path', () => {
    expect(speakerProfileHref('ai-space-jam', 'lyra-kest')).toBe(
      '/events/ai-space-jam/speakers/lyra-kest',
    );
  });
});

describe('SpeakerCard session href source-contract (#833)', () => {
  const card = source('src/components/speaker-card.tsx');
  const past = source('src/components/past-speakers.tsx');
  const directory = source('src/components/speaker-directory-client.tsx');

  it('imports and uses the shared helper on front and back faces', () => {
    expect(card).toMatch(/from ["']@\/lib\/speaker-session-href["']/);
    expect(card).toContain('speakerSessionHref');
    expect(card).toContain('speakerProfileHref');
    // No inline schedule deep-links that can drift from the helper.
    expect(card).not.toMatch(
      /`\/events\/\$\{eventSlug\}\/schedule#session-\$\{/,
    );
  });

  it('exposes a front-face primary session link (not only back)', () => {
    // Front face primary talk title uses the shared helper (via primarySessionHref).
    expect(card).toContain(
      'speakerSessionHref(eventSlug, primary.sessionId)',
    );
    expect(card).toContain('primarySessionHref');
    expect(card).toMatch(
      /primary\s*&&\s*primarySessionHref[\s\S]*href=\{primarySessionHref\}/,
    );
    // Back-face talk list still uses the helper per talk.
    expect(card).toMatch(
      /talks\.map\(\(talk\)[\s\S]*speakerSessionHref\(eventSlug,\s*talk\.sessionId\)/,
    );
  });

  it('directory uses the shared session helper; past-speakers link to schedule without fragments', () => {
    expect(directory).toContain('speakerSessionHref');
    // Homepage past tiles use /schedule only — no #session- hrefs.
    expect(past).toContain('/schedule');
    expect(past).not.toContain('speakerSessionHref');
    expect(past).not.toMatch(/href=\{[^}]*session-/);
    expect(past).toContain('`/events/${speaker.eventSlug}/schedule`');
  });
});
