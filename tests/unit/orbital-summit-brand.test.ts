/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Guards the Orbital Summit demo branding: the event logo is wired and every
 * seeded speaker uses a painted demo portrait (public/avatars/space-jam),
 * never a DiceBear robot. Asserts against the seed source (it calls main() on
 * import), matching the readFileSync convention used by other seed tests.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const SEED = join(ROOT, 'scripts', 'seed-orbital-summit-2026.ts');
const src = readFileSync(SEED, 'utf8');

/** Keys + values of the SPEAKER_AVATARS map. */
const avatarBlock = src.slice(
  src.indexOf('const SPEAKER_AVATARS'),
  src.indexOf('};', src.indexOf('const SPEAKER_AVATARS')),
);
const avatarKeys = [...avatarBlock.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => ({
  name: m[1],
  path: m[2],
}));

/** Every speaker `name:` in the SPEAKERS array. */
const speakersBlock = src.slice(
  src.indexOf('const SPEAKERS'),
  src.indexOf('];', src.indexOf('const SPEAKERS')),
);
const speakerNames = [...speakersBlock.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]);

describe('Orbital Summit demo branding', () => {
  it('wires the generated event logo', () => {
    expect(src).toContain('logoUrl: "/events/orbital-summit-2026/logo.svg"');
    for (const f of ['logo.svg', 'logo-on-light.svg']) {
      expect(
        existsSync(join(ROOT, 'public', 'events', 'orbital-summit-2026', f)),
        `missing ${f}`,
      ).toBe(true);
    }
  });

  it('maps every speaker to a painted demo portrait (no robots)', () => {
    expect(speakerNames.length).toBeGreaterThan(0);
    const mapped = new Set(avatarKeys.map((a) => a.name));
    for (const name of speakerNames) {
      expect(mapped.has(name), `speaker not mapped to a portrait: ${name}`).toBe(true);
    }
  });

  it('points every avatar at a committed space-jam portrait, never DiceBear', () => {
    expect(avatarKeys.length).toBeGreaterThan(0);
    for (const { path } of avatarKeys) {
      expect(path).toMatch(/^\/avatars\/space-jam\/[a-z0-9-]+\.webp$/);
      expect(path).not.toContain('dicebear');
      expect(
        existsSync(join(ROOT, 'public', path.replace(/^\//, ''))),
        `missing portrait file: ${path}`,
      ).toBe(true);
    }
  });
});
