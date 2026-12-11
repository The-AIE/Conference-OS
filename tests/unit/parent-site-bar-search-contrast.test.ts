/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The parent bar is white. Its resting link colour is text-slate-600 and the
 * light search trigger is text-stone-700. This computes those ratios from the
 * Tailwind theme. It does not depend on #1257db. A missing token or a missing
 * theme file fails the test.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const header = readFileSync(path.resolve(process.cwd(), 'src/components/parent-site-header.tsx'), 'utf8');
const css = readFileSync(path.resolve(process.cwd(), 'src/components/parent-site-header.module.css'), 'utf8');
const layout = readFileSync(path.resolve(process.cwd(), 'src/app/(public)/public-layout-client.tsx'), 'utf8') +
  readFileSync(path.resolve(process.cwd(), 'src/app/(public)/public-layout-navigation.tsx'), 'utf8') +
  readFileSync(path.resolve(process.cwd(), 'src/app/(public)/public-standalone-header.tsx'), 'utf8') +
  readFileSync(path.resolve(process.cwd(), 'src/app/(public)/public-family-site-bar.tsx'), 'utf8') +
  readFileSync(path.resolve(process.cwd(), 'src/app/(public)/public-navigation-styles.ts'), 'utf8');
const searchToggle = readFileSync(path.resolve(process.cwd(), 'src/components/search-toggle.tsx'), 'utf8');
const tailwindTheme = readFileSync(path.resolve(process.cwd(), 'node_modules/tailwindcss/theme.css'), 'utf8');

/** Tailwind v4 default palette is oklch; convert to sRGB for WCAG 2.x. */
function oklchToSrgb(Lpct: number, C: number, h: number): readonly number[] {
  const L = Lpct / 100;
  const hRad = (h * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  const toSrgb = (channel: number): number => {
    const encoded =
      channel <= 0.0031308
        ? 12.92 * channel
        : 1.055 * Math.pow(Math.max(channel, 0), 1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(1, encoded)) * 255);
  };
  return [toSrgb(rLin), toSrgb(gLin), toSrgb(bLin)];
}

function hexToRgb(hex: string): readonly number[] {
  const normalized = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const n = Number.parseInt(normalized.slice(1), 16);
  if (!Number.isFinite(n)) throw new Error(`Unreadable colour ${hex}`);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function readThemeColor(token: string): readonly number[] {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const oklch = tailwindTheme.match(
    new RegExp(`${escaped}:\\s*oklch\\(([0-9.]+)%\\s+([0-9.]+)\\s+([0-9.]+)\\)`, 'i'),
  );
  if (oklch?.[1] && oklch[2] && oklch[3]) {
    return oklchToSrgb(Number.parseFloat(oklch[1]), Number.parseFloat(oklch[2]), Number.parseFloat(oklch[3]));
  }
  const hex = tailwindTheme.match(new RegExp(`${escaped}:\\s*(#[0-9a-fA-F]{3,8})\\b`));
  if (hex?.[1]) return hexToRgb(hex[1]);
  throw new Error(`Missing colour token ${token}`);
}

function relativeLuminance(rgb: readonly number[]): number {
  const [red, green, blue] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: readonly number[], background: readonly number[]): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}

function requireClassToken(source: string, label: string, pattern: RegExp): string {
  const match = source.match(pattern);
  if (!match?.[1]) throw new Error(`${label} has no resolvable colour class`);
  return match[1];
}

/** Palette utility (`slate-600`) or an arbitrary paint (`[#1257db]`). */
function resolvePainted(token: string): readonly number[] {
  const arbitrary = token.match(/^\[(#[0-9a-fA-F]{6})\]$/);
  if (arbitrary?.[1]) return hexToRgb(arbitrary[1]);
  return readThemeColor(`--color-${token}`);
}

function rgbToHex(rgb: readonly number[]): string {
  return rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('');
}

describe('parent bar contrast does not depend on #1257db', () => {
  it('paints the bar white and refuses the old sky blue', () => {
    expect(header).toMatch(/data-testid="parent-site-bar"/);
    expect(header).toMatch(/\bbg-white\b/);
    expect(`${header}\n${css}\n${layout}`).not.toMatch(/#1257db/i);
    expect(css).not.toMatch(/background\s*:/i);
  });

  it('computes AA contrast for the resting link colour and the light search trigger on white', () => {
    const linkToken = requireClassToken(
      layout,
      'parent bar link',
      /const parentBarLinkClass[\s\S]*?:\s*'text-(slate-\d+|\[#[0-9a-fA-F]{6}\])\s/, // the inactive branch of the ternary
    );
    const searchToken = requireClassToken(
      searchToggle,
      'light search trigger',
      /headerTone === 'light'[\s\S]*?\? '([^']*text-(?:stone|slate)-\d+[^']*)'/,
    );
    const searchShade = searchToken.match(/text-((?:stone|slate)-\d+)/)?.[1];
    if (!searchShade) throw new Error('light search trigger has no stone or slate text colour');
    if (!layout.includes('headerTone="light"')) {
      throw new Error('parent bar search does not use the light trigger');
    }

    const white = readThemeColor('--color-white');
    const link = resolvePainted(linkToken);
    const search = resolvePainted(searchShade);
    const linkRatio = contrastRatio(link, white);
    const searchRatio = contrastRatio(search, white);
    expect(linkRatio).toBeGreaterThanOrEqual(4.5);
    expect(searchRatio).toBeGreaterThanOrEqual(4.5);
    // Class names such as slate-900 never equal this hex. Compare the painted sRGB.
    const retiredSky = '1257db';
    expect(rgbToHex(link)).not.toBe(retiredSky);
    expect(rgbToHex(search)).not.toBe(retiredSky);
  });
});
