/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #918 — Space Jam demo shop window: brand lockup on the event page,
 * per-event feature art on homepage cards, speaker cards worthy of the
 * painted portraits. Source-contract + file existence — the seed is
 * operator-run and is never executed here.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import briefs from '../../scripts/space-jam-feature-briefs.json';
import portraits from '../../scripts/space-jam-portrait-briefs.json';
import { eventCardFeatureImageUrl } from '../../src/lib/event-card-presentation';

const ROOT = join(__dirname, '..', '..');

function source(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

describe('Space Jam shop window lockup + feature art (#918)', () => {
  const seed = source('scripts/seed-ai-space-jam.ts');

  it('seeds the standing brand lockup as Event.logoUrl, not the generated event-logo route', () => {
    expect(seed).toContain(
      'const EVENT_LOGO_URL = "/brand/space-jam-lockup.svg"',
    );
    expect(seed).toContain('logoUrl: EVENT_LOGO_URL');
    expect(seed).not.toMatch(/logoUrl:\s*"\/events\/ai-space-jam\/logo\.svg"/);
    expect(existsSync(join(ROOT, 'public/brand/space-jam-lockup.svg'))).toBe(
      true,
    );
  });

  it('seeds Event.bannerUrl at the committed feature painting', () => {
    expect(seed).toContain(
      'const EVENT_FEATURE_IMAGE_URL = "/events/ai-space-jam/feature.webp"',
    );
    expect(seed).toContain('bannerUrl: EVENT_FEATURE_IMAGE_URL');
    expect(
      existsSync(join(ROOT, 'public/events/ai-space-jam/feature.webp')),
    ).toBe(true);
  });

  it('event public hero renders resolved.logoUrl as the lockup', () => {
    const hero = source(
      'src/app/(public)/events/[eventSlug]/components/landing-sections/hero.tsx',
    );
    expect(hero).toContain('resolved.logoUrl');
    expect(hero).toContain('data-testid="event-hero-lockup"');
  });
});

describe('Space Jam feature-image brief pipeline (#918)', () => {
  it('reuses the locked portrait render spec instead of copying it', () => {
    expect(briefs.styleSpec.renderSource).toContain(
      'space-jam-portrait-briefs.json',
    );
    expect(portraits.styleSpec.render).toMatch(/ALEX ROSS PAINTED REALISM/);
    const promptScript = source('scripts/space-jam-feature-prompt.mjs');
    expect(promptScript).toContain('portraitsDoc.styleSpec.render');
    expect(promptScript).toContain('featuresDoc.styleSpec.framing');
  });

  it('catalogs the Space Jam feature and maps it to the committed public path', () => {
    expect(briefs.styleSpec.aspectRatio).toBe('16:9');
    const jam = briefs.features.find((f) => f.slug === 'ai-space-jam');
    expect(jam).toBeDefined();
    expect(jam?.eventSlug).toBe('ai-space-jam');
    expect(jam?.publicPath).toBe('/events/ai-space-jam/feature.webp');
    expect(jam?.subject.length).toBeGreaterThan(40);
  });
});

describe('eventCardFeatureImageUrl (#918)', () => {
  it('returns a trimmed bannerUrl and treats blank as missing', () => {
    expect(
      eventCardFeatureImageUrl({
        bannerUrl: '/events/ai-space-jam/feature.webp',
      }),
    ).toBe('/events/ai-space-jam/feature.webp');
    expect(
      eventCardFeatureImageUrl({ bannerUrl: '  /events/demo/feature.webp  ' }),
    ).toBe('/events/demo/feature.webp');
    expect(eventCardFeatureImageUrl({ bannerUrl: '   ' })).toBeNull();
    expect(eventCardFeatureImageUrl({ bannerUrl: null })).toBeNull();
    expect(eventCardFeatureImageUrl({})).toBeNull();
  });

  it('points an allowlisted data-URI banner at the cacheable route', () => {
    const dataUri = 'data:image/png;base64,aGVsbG8=';
    expect(
      eventCardFeatureImageUrl({ bannerUrl: dataUri, slug: 'summit' }),
    ).toBe('/api/events/summit/banner');
    expect(
      eventCardFeatureImageUrl({
        bannerUrl: `  ${dataUri}  `,
        slug: 'a b',
      }),
    ).toBe('/api/events/a%20b/banner');
    expect(eventCardFeatureImageUrl({ bannerUrl: dataUri })).toBe(dataUri);
    expect(eventCardFeatureImageUrl({ bannerUrl: dataUri, slug: '   ' })).toBe(
      dataUri,
    );
    expect(
      eventCardFeatureImageUrl({
        bannerUrl: 'data:image/svg+xml;base64,aGVsbG8=',
        slug: 'summit',
      }),
    ).toBe('data:image/svg+xml;base64,aGVsbG8=');
    expect(
      eventCardFeatureImageUrl({
        bannerUrl: 'https://cdn.example/banner.png',
        slug: 'summit',
      }),
    ).toBe('https://cdn.example/banner.png');
  });
});

describe('speaker surfaces use bleed portraits, not circular avatars (#918)', () => {
  it('orbit SpeakerCard composites the trading-card face', () => {
    const card = source('src/components/speaker-card.tsx');
    expect(card).toContain('SpeakerTradingCardFace');
    expect(card).toContain('data-speaker-variant="flip-dense"');
    expect(card).toContain('speakerSessionHref(eventSlug, primary.sessionId)');
  });

  it('homepage past-speakers and event landing orbit speakers share the trading-card face', () => {
    const past = source('src/components/past-speakers.tsx');
    const landing = source(
      'src/app/(public)/events/[eventSlug]/components/landing-sections/speakers.tsx',
    );
    expect(past).toContain('SpeakerTradingCardFace');
    expect(past).not.toMatch(/rounded-full object-cover/);
    expect(landing).toContain('SpeakerTradingCardFace');
    expect(past).toContain('`/events/${speaker.eventSlug}/schedule`');
  });

  it('homepage event cards render the feature image helper', () => {
    const directory = source('src/components/events-directory.tsx');
    expect(directory).toContain('eventCardFeatureImageUrl');
    expect(directory).toContain('data-testid="event-card-feature"');
  });

  it('event card feature images load lazily below the hero (#2292)', () => {
    const directory = source('src/components/events-directory.tsx');
    const img = directory.slice(directory.indexOf('src={featureImageUrl}'), directory.indexOf('data-testid="event-card-feature"'));
    expect(img).toContain('loading="lazy"');
    expect(img).toContain('decoding="async"');
  });
});
