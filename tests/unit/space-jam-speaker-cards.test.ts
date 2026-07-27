/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * #725 — exercise the speaker-card combination/compositing pipeline against
 * the AI Space Jam demo cast (painted portraits under public/avatars/space-jam).
 *
 * Interpretation: "combination process" = compositing avatar + name + title +
 * session into the night-sky OG share card (/api/og/speaker-card), not a
 * separate merge step. Asserts against the seed source (readFileSync — the
 * seed calls main() on import) so we never need a live DB.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  resolveSpeakerCardPhotoUrl,
  speakerCardNameFontSize,
  speakerCardTalkTitleFontSize,
  speakerInitials,
} from '@/lib/speaker-share';

const ROOT = join(__dirname, '..', '..');
const SEED = join(ROOT, 'scripts', 'seed-ai-space-jam.ts');
const src = readFileSync(SEED, 'utf8');
const ORIGIN = 'https://demo.conference-os.example';

/** Speakers map: `key: { name: "…", title: "…", company: "…", … }` */
const speakersBlock = src.slice(
  src.indexOf('const SPEAKERS: Record<string, Speaker> = {'),
  src.indexOf('};', src.indexOf('const SPEAKERS: Record<string, Speaker> = {')) + 2,
);

const speakers = [...speakersBlock.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]);
const titles = [...speakersBlock.matchAll(/title:\s*"([^"]+)"/g)].map((m) => m[1]);
const companies = [...speakersBlock.matchAll(/company:\s*"([^"]+)"/g)].map((m) => m[1]);

/** Session talk titles from the SESSIONS catalog (long titles stress text fit). */
const sessionsStart = src.indexOf('const SESSIONS');
const sessionsBlock =
  sessionsStart >= 0
    ? src.slice(sessionsStart, src.indexOf('];', sessionsStart) + 2)
    : '';
const talkTitles = [...sessionsBlock.matchAll(/title:\s*"([^"]+)"/g)].map((m) => m[1]);

/** Portrait slug set from the seed — only these get painted assets. */
const portraitBlock = src.slice(
  src.indexOf('const PORTRAIT_SLUGS = new Set(['),
  src.indexOf(']);', src.indexOf('const PORTRAIT_SLUGS = new Set([')) + 3,
);
const portraitSlugs = new Set(
  [...portraitBlock.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]),
);

function portraitSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function seedSpeakerPhotoUrl(name: string): string {
  const slug = portraitSlug(name);
  if (portraitSlugs.has(slug)) {
    return `/avatars/space-jam/${slug}.webp`;
  }
  return `https://api.dicebear.com/9.x/bottts/png?seed=${encodeURIComponent(name)}`;
}

describe('AI Space Jam speaker-card compositing (#725)', () => {
  it('parses the demo cast and session catalog from the seed', () => {
    expect(speakers.length).toBeGreaterThan(10);
    expect(titles.length).toBe(speakers.length);
    expect(companies.length).toBe(speakers.length);
    expect(talkTitles.length).toBeGreaterThan(10);
    expect(portraitSlugs.size).toBeGreaterThan(10);
  });

  it('composites a same-origin portrait URL for every painted demo speaker', () => {
    let painted = 0;
    for (const name of speakers) {
      const photo = seedSpeakerPhotoUrl(name);
      if (!photo.startsWith('/avatars/space-jam/')) continue;
      painted += 1;
      const resolved = resolveSpeakerCardPhotoUrl(ORIGIN, photo);
      expect(resolved, `portrait resolve failed for ${name}`).toBe(
        `${ORIGIN}${photo}`,
      );
      expect(
        existsSync(join(ROOT, 'public', photo.replace(/^\//, ''))),
        `missing portrait file for ${name}: ${photo}`,
      ).toBe(true);
      // Combination inputs the OG route needs: avatar + name + title/session fit.
      expect(speakerInitials(name).length).toBeGreaterThan(0);
      expect(speakerCardNameFontSize(name)).toBeGreaterThanOrEqual(26);
      expect(speakerCardNameFontSize(name)).toBeLessThanOrEqual(32);
    }
    expect(painted, 'expected painted Space Jam cast members').toBeGreaterThan(10);
  });

  it('falls back (null photo URL) when a speaker has no painted avatar', () => {
    // Seed emits DiceBear for anyone outside PORTRAIT_SLUGS — OG must not
    // fetch that host; initials replace the avatar ring.
    const dicebear = seedSpeakerPhotoUrl('Totally Unknown Speaker');
    expect(dicebear).toContain('dicebear.com');
    expect(resolveSpeakerCardPhotoUrl(ORIGIN, dicebear)).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(ORIGIN, null)).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(ORIGIN, '')).toBeNull();
    // Initials still render so the card never blanks the avatar column.
    // First + last of the first two tokens only (speakerInitials contract).
    expect(speakerInitials('Totally Unknown Speaker')).toBe('TU');
  });

  it('sizes every demo talk title and speaker role line for the card layout', () => {
    for (const talk of talkTitles) {
      const size = speakerCardTalkTitleFontSize(talk);
      expect(size, `talk size out of range: ${talk}`).toBeGreaterThanOrEqual(26);
      expect(size).toBeLessThanOrEqual(38);
      // Long Space Jam titles must step down so the text column fits.
      if (talk.length > 60) expect(size).toBeLessThanOrEqual(30);
      if (talk.length > 90) expect(size).toBe(26);
    }
    for (let i = 0; i < speakers.length; i++) {
      const role = [titles[i], companies[i]].filter(Boolean).join(' · ');
      expect(role.length).toBeGreaterThan(0);
      // Role line is plain text on the card; ensure it is non-empty composite input.
      expect(`${speakers[i]} — ${role}`).toMatch(/\S+ — \S+/);
    }
  });

  it('keeps Space Jam portrait paths on the seed speakerPhotoUrl contract', () => {
    // Guard: if the seed ever switches painted speakers to remote URLs, the
    // OG same-origin compositor would silently fall back to initials.
    expect(src).toContain('return `/avatars/space-jam/${slug}.webp`');
    expect(src).toContain('speakerPhoto: photo');
  });
});
