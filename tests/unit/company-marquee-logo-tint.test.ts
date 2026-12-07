/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CompanyMarquee, type MarqueeEntry } from '../../src/components/company-marquee';

/**
 * #1176: brightness-0/invert only works on transparent PNG/SVG artwork —
 * against an opaque JPEG (most real sponsor logos in practice) it turns
 * the whole rectangle into a solid white or black block. Sponsor logo
 * images must render full-color, untinted. Only the vetted single-color
 * /org-marks/ vectors are flattened on purpose.
 */
const FLATTENING = /brightness-0|\binvert\b|brightness\(0\)|invert\(/;

function imgClasses(markup: string): Array<{ src: string; className: string }> {
  return [...markup.matchAll(/<img[^>]*?src="([^"]*)"[^>]*?class="([^"]*)"/g)].map((match) => ({
    src: match[1],
    className: match[2],
  }));
}

describe('company marquee sponsor logo tint (#1176)', () => {
  it('company logo images never carry a monochrome tint filter', () => {
    const items: MarqueeEntry[] = [
      { name: 'Opaque', imageUrl: 'https://example.com/sponsor.jpg', kind: 'company' },
      { name: 'Transparent', imageUrl: 'https://example.com/sponsor.png', kind: 'company' },
      { name: 'Multicolor vector', imageUrl: 'https://example.com/sponsor.svg', kind: 'company' },
      { name: 'Mark', imageUrl: '/org-marks/example.svg', kind: 'company' },
    ];
    for (const variant of ['orbit', 'broadside'] as const) {
      for (const tone of ['color', 'grayscale'] as const) {
        const images = imgClasses(renderToStaticMarkup(createElement(CompanyMarquee, { items, variant, tone })));
        const logos = images.filter(({ src }) => !src.includes('/org-marks/'));
        expect(logos.length, `${variant}/${tone}`).toBeGreaterThanOrEqual(3);
        for (const { src, className } of logos) {
          expect(className, `${variant}/${tone} ${src}`).not.toMatch(FLATTENING);
        }
        // The filter check above would be vacuous if it could not see one.
        const marks = images.filter(({ src }) => src.includes('/org-marks/'));
        expect(marks.length, `${variant}/${tone} mark`).toBeGreaterThan(0);
        for (const { className } of marks) expect(className).toMatch(FLATTENING);
      }
    }
  });
});
