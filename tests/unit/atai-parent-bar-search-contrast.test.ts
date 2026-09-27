/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * The ATA site bar is blue (#1257db). SearchToggle's button sits inside a
 * positioning wrapper, so without its own hook the magnifying glass and the
 * "Search (⌘K)" label could fall back to a tone colour on blue (well under
 * WCAG AA). These checks pin the hook on the header's search pill and in every
 * colour, state and forced-colors rule of the site-bar stylesheet.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.resolve(process.cwd(), 'src/components/atai-site-header.module.css'), 'utf8');
const header = readFileSync(path.resolve(process.cwd(), 'src/components/atai-site-header.tsx'), 'utf8');
const HOOK = ':global(.atai-site-search) > button';

/** Rules as { selectors, body }, with the forced-colors block kept separate. */
function rules(source: string) {
  return [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({
    raw: m[1],
    // Split on top-level commas only, so `:is(:hover, :focus-visible)` stays one selector.
    selectors: m[1].split(/,(?![^()]*\))/).map((s) => s.trim()),
    body: m[2],
  }));
}

const forcedStart = css.indexOf('@media (forced-colors: active)');
const normal = rules(css.slice(0, forcedStart));
const forced = rules(css.slice(forcedStart));

describe('ATA parent bar search icon contrast', () => {
  it('gives the parent-bar SearchToggle the public-parent-search hook', () => {
    const toggle = header.match(/<SearchToggle[\s\S]*?\/>/)?.[0] ?? '';
    // The wrapper's className (not buttonClassName) carries the hook.
    expect(toggle).toMatch(/\sclassName="[^"]*\batai-site-search\b/);
    expect(toggle).toMatch(/label="Search \(⌘K\)"/);
  });

  it('paints the search button white on the blue bar', () => {
    const rule = normal.find((r) => r.selectors.some((s) => s === `.sky ${HOOK}`));
    expect(rule?.body).toMatch(/color:\s*#fff/);
    const sky = normal.find((r) => r.selectors.includes('.sky'));
    expect(sky?.body).toMatch(/#1257db/);
  });

  it('keeps hover, focus and open states white on the darker blue', () => {
    const rule = normal.find((r) =>
      r.selectors.some(
        (s) =>
          s.startsWith(`.sky ${HOOK}:is(`) &&
          s.includes(':hover') &&
          s.includes(':focus-visible') &&
          s.includes("[aria-expanded='true']"),
      ),
    );
    expect(rule?.body).toMatch(/color:\s*#fff/);
    expect(rule?.body).toMatch(/background-color:\s*#104fc8/);
  });

  it('draws the white focus outline on the search button', () => {
    const rule = normal.find((r) => r.selectors.some((s) => s.endsWith(`${HOOK}:focus-visible`)));
    expect(rule?.body).toMatch(/outline:\s*2px solid #fff/);
  });

  it('falls back to CanvasText in forced-colors mode', () => {
    const rule = forced.find((r) => r.selectors.some((s) => s.endsWith(HOOK)));
    expect(rule?.body).toMatch(/color:\s*CanvasText/);
  });
});
