/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #1846 lane B2: the public homepage must walk the registry. Leaving the
 * nine blocks in `page.tsx` (source order) is the lane-reject rule — this
 * file is the gate that fails that shape.
 */
const source = readFileSync(
  join(process.cwd(), 'src/app/(public)/page.tsx'),
  'utf8',
);

describe('homepage page source (#1846 lane B2)', () => {
  it('renders from the registry rather than inlined section blocks', () => {
    expect(source).toContain('loadHomepageCampaignState(');
    expect(source).toContain('campaignState.plan');
    expect(source).toContain('renderHomepage(');

    expect(source).not.toContain('<section');
    expect(source).not.toMatch(/createElement\(\s*['"`]section['"`]/);
    // Aliased or dynamic tags (const Section = 'section'; <Section>) cannot be
    // caught by a "<section" search, so the gate enumerates every JSX tag in
    // the file (comments stripped, generics excluded by the lookbehind) and
    // pins the set: the outer wrapper, DemoDiscovery, campaign bridge,
    // and identity JSON-LD (#2007), nothing else.
    const withoutComments = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const jsxTags = new Set(
      [...withoutComments.matchAll(/(?<![\w])<([A-Za-z][\w.]*)(?=[\s/>])/g)].map(
        (match) => match[1],
      ),
    );
    expect([...jsxTags].sort()).toEqual([
      'DemoDiscovery',
      'HomepageCampaignPhaseBridge',
      'JsonLdScript',
      'div',
    ]);
    // …and exactly one <div>: the outer wrapper. A block smuggled back as a
    // plain <div> would be a second one.
    expect(withoutComments.match(/(?<![\w])<div(?=[\s/>])/g)).toHaveLength(1);
    // No element factories at all in the page, and no 'section' string that a
    // factory or alias could be fed.
    expect(withoutComments).not.toMatch(/\bcreateElement\s*\(|\bjsxs?\s*\(/);
    expect(withoutComments).not.toMatch(/['"`]section['"`]/);
    expect(source).not.toContain('hasSection(');
    expect(source).not.toContain('findSection(');

    // The one import from homepage-renderers, parsed as a brace list so the
    // check cannot span two import declarations (Codex finding, lane B2).
    const imports = source.match(
      /import\s*\{([^}]*)\}\s*from\s*['"]@\/components\/homepage-renderers['"]/,
    );
    expect(imports).not.toBeNull();
    const named = (imports?.[1] ?? '')
      .split(',')
      .map((name) => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0])
      .filter(Boolean);
    expect(named).toContain('RENDERERS');
    expect(named).not.toContain('RENDERABLE');
    // Nothing else may supply them.
    expect(source).not.toMatch(
      /import\s*\{[^}]*\bRENDERERS\b[^}]*\}\s*from(?!\s*['"]@\/components\/homepage-renderers['"])/,
    );
  });
});
