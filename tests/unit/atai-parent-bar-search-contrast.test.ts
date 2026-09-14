/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * The ATA parent bar is blue (#1257db). Its utilities rules only reach direct
 * children of `.public-parent-utilities`, and SearchToggle's button sits inside
 * a positioning wrapper, so without its own hook the magnifying glass renders
 * in the light-tone stone-700 on blue (well under WCAG AA). These checks pin
 * the hook in the layout and in every colour, state and forced-colors rule.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.resolve(process.cwd(), 'src/components/atai-parent-bar.module.css'), 'utf8');
const layout = readFileSync(path.resolve(process.cwd(), 'src/app/(public)/public-layout-client.tsx'), 'utf8');
const HOOK = ':global(.public-parent-search) > button';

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
    const toggle = layout.match(/<SearchToggle[\s\S]*?\/>/)?.[0] ?? '';
    expect(toggle).toMatch(/className="[^"]*\bpublic-parent-search\b/);
  });

  it('paints the search button white on the blue bar', () => {
    const rule = normal.find((r) => r.selectors.some((s) => s.endsWith(HOOK)));
    expect(rule?.body).toMatch(/color:\s*#fff/);
  });

  it('keeps hover, focus and open states white on the darker blue', () => {
    const rule = normal.find((r) =>
      r.selectors.some(
        (s) =>
          s.startsWith(`.bar ${HOOK}:is(`) &&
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
