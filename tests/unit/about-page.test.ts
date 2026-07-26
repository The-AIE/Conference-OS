/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const aboutPage = readFileSync(
  join(process.cwd(), 'src/app/(public)/about/page.tsx'),
  'utf8',
);

describe('public About page (#751)', () => {
  it('uses the public layout landmark and provides an accessible primary heading', () => {
    const publicLayout = readFileSync(
      join(process.cwd(), 'src/app/(public)/layout.tsx'),
      'utf8',
    );
    expect(publicLayout).toContain('<main id="main-content"');
    expect(aboutPage).not.toContain('<main');
    expect(aboutPage).not.toContain('id="main-content"');
    expect(aboutPage).toContain('aria-labelledby="about-heading"');
    expect(aboutPage).toContain('<h1');
    expect(aboutPage).toContain('id="about-heading"');
    expect(aboutPage).toContain('Events organized with clarity');
  });

  it('keeps navigation on same-origin public routes', () => {
    expect(aboutPage).toContain('href="/events"');
    expect(aboutPage).toContain('href="/news"');
    expect(aboutPage).not.toContain('target="_blank"');
  });
});
