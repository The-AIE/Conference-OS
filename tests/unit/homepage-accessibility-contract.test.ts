/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SizzleReel } from '@/components/sizzle-reel';

const WHITE = [0xff, 0xff, 0xff] as const;

function readColorToken(source: string, token: string): readonly number[] {
  const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(
    new RegExp(`${escapedToken}:\\s*#([0-9a-f]{6})`, 'i'),
  );
  if (!match?.[1]) throw new Error(`Missing six-digit color token ${token}`);
  return [0, 2, 4].map((offset) =>
    Number.parseInt(match[1]!.slice(offset, offset + 2), 16),
  );
}

function relativeLuminance(rgb: readonly number[]): number {
  const [red, green, blue] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function composite(
  foreground: readonly number[],
  background: readonly number[],
  alpha: number,
): number[] {
  return foreground.map(
    (channel, index) => channel * alpha + background[index] * (1 - alpha),
  );
}

function contrastRatio(
  foreground: readonly number[],
  background: readonly number[],
): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}

describe('homepage accessibility contract', () => {
  it('preserves the shared SizzleReel name and renders all information without JavaScript or hover', () => {
    const html = renderToStaticMarkup(
      createElement(SizzleReel, {
        videoUrl: 'https://example.test/reel.mp4',
        posterUrl: 'https://example.test/poster.jpg',
      }),
    );

    expect(html).toContain(
      'aria-label="Play sizzle reel (opens in a new tab)"',
    );
    expect(html.match(/Play sizzle reel \(opens in a new tab\)/g)).toHaveLength(1);
    expect(html).toContain('Thirty seconds');
    expect(html).toContain('What it actually feels like');
    expect(html).toContain('motion-safe:transition-opacity');
    expect(html).toContain('motion-safe:group-hover:opacity-75');
    expect(html).toContain('motion-safe:transition-transform');
    expect(html).toContain('motion-safe:group-hover:scale-105');
    expect(html).not.toContain(' transition group-hover:opacity-75');
    expect(html).not.toContain(' transition group-hover:scale-105');
    expect(html).not.toContain('opacity-0');
    expect(html).not.toContain('<script');
  });

  it('pins NEWS small copy to a default color pair above 4.5 to 1', () => {
    const rendererSource = readFileSync(
      join(process.cwd(), 'src/components/homepage-renderers.tsx'),
      'utf8',
    );
    const globalCss = readFileSync(
      join(process.cwd(), 'src/app/globals.css'),
      'utf8',
    );
    const space800 = readColorToken(globalCss, '--color-space-800');
    const newsStart = rendererSource.indexOf('  NEWS:');
    const newsEnd = rendererSource.indexOf('  NEWSLETTER:', newsStart);
    const newsSource = rendererSource.slice(newsStart, newsEnd);
    const renderedWhite50 = composite(WHITE, space800, 0.5);

    expect(newsStart).toBeGreaterThanOrEqual(0);
    expect(newsEnd).toBeGreaterThan(newsStart);
    expect(newsSource).toContain('bg-space-800');
    expect(newsSource.match(/text-white\/50/g)).toHaveLength(2);
    expect(newsSource).not.toContain('text-white/45');
    expect(contrastRatio(renderedWhite50, space800)).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it('pins COMMITMENT stat sources to their real card surface above 4.5 to 1', () => {
    const commitmentSource = readFileSync(
      join(process.cwd(), 'src/components/homepage/commitment.tsx'),
      'utf8',
    );
    const globalCss = readFileSync(
      join(process.cwd(), 'src/app/globals.css'),
      'utf8',
    );
    const space900 = readColorToken(globalCss, '--color-space-900');
    const cardSurface = composite(WHITE, space900, 0.04);
    const renderedWhite50 = composite(WHITE, cardSurface, 0.5);

    expect(commitmentSource).toContain('bg-space-900');
    expect(commitmentSource).toContain('bg-white/[0.04]');
    expect(commitmentSource).toContain(
      'text-xs leading-relaxed text-white/50',
    );
    expect(commitmentSource).not.toContain('text-white/45');
    expect(contrastRatio(renderedWhite50, cardSurface)).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});
