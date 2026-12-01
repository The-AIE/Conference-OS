/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { mkdtempSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  fontFaceCss,
  neutralSiteChrome,
  parseSiteChrome,
  parseSiteChromeJson,
  resolveChromeIcons,
  SiteChromeConfigError,
} from '@/lib/site-chrome-config';
import { loadSiteChrome, resolvePublicAsset } from '@/lib/site-chrome-load';

const EXAMPLE = join(process.cwd(), 'config/examples/site-chrome.example.json');
const RETIRED_RESIDUE = /product-horizontal|product-favicon|all things ai|all things open|the aie network|allthingsai|allthingsopen|theaie\.net|aie-network|Why the Triangle|why-the-triangle|How We Dogfood AI|dogfooding-ai|Build an Agent Day|build-an-agent-day/i;
const RESIDUE = /allthingsai|allthingsopen|theaie\.net|ATAI_|isAllThingsAi|example-conference|example\.invalid|Example Conference|example-icons-v1/i;

/** ProcessEnv requires NODE_ENV. Tests pass only the chrome key. */
function chromeEnv(values: { SITE_CHROME_CONFIG?: string } = {}): NodeJS.ProcessEnv {
  return values as NodeJS.ProcessEnv;
}

describe('neutral site chrome', () => {
  it('is the product palette when no file is configured', () => {
    for (const env of [chromeEnv(), chromeEnv({ SITE_CHROME_CONFIG: '' }), chromeEnv({ SITE_CHROME_CONFIG: '   ' })]) {
      const chrome = loadSiteChrome({ env });
      expect(chrome.presentation).toBe('compact');
      expect(chrome.eventBar).toBeNull();
      expect(chrome.header.groups).toEqual([]);
      expect(chrome.header.wordmarkFilter).toBeNull();
      expect(chrome.header.background.color).toBe('#ffffff');
      expect(chrome.footer.variant).toBe('product');
      expect(chrome.footer.useOnEventPages).toBe(false);
      expect(chrome.marquee).toEqual({ tile: 'standard', preferPlaceMarks: false });
      expect(chrome.icons).toBeNull();
      expect(JSON.stringify(chrome)).not.toMatch(RESIDUE);
    }
  });

  it('returns a fresh object so a caller cannot change the next read', () => {
    const first = neutralSiteChrome();
    first.header.foreground = '#000000';
    expect(neutralSiteChrome().header.foreground).toBe('#0f172a');
  });
});

describe('a configured file that cannot be evaluated fails', () => {
  it('throws when the path is missing instead of returning neutral', () => {
    const missing = join(tmpdir(), 'site-chrome-missing.json');
    expect(() => loadSiteChrome({ env: chromeEnv({ SITE_CHROME_CONFIG: missing }) })).toThrow(SiteChromeConfigError);
    try {
      loadSiteChrome({ env: chromeEnv({ SITE_CHROME_CONFIG: missing }) });
    } catch (error) {
      expect(error).toBeInstanceOf(SiteChromeConfigError);
      expect((error as SiteChromeConfigError).code).toBe('missing');
    }
  });

  it('throws when the path is not a file', () => {
    expect(() => loadSiteChrome({ env: chromeEnv({ SITE_CHROME_CONFIG: tmpdir() }) })).toThrow(SiteChromeConfigError);
    try {
      loadSiteChrome({ env: chromeEnv({ SITE_CHROME_CONFIG: tmpdir() }) });
    } catch (error) {
      expect((error as SiteChromeConfigError).code).toBe('not-file');
    }
  });

  it('throws when the file cannot be read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-chrome-'));
    const path = join(dir, 'chrome.json');
    writeFileSync(path, '{"presentation":"compact"}');
    expect(() => loadSiteChrome({
      env: chromeEnv({ SITE_CHROME_CONFIG: path }),
      readFileSync: () => {
        throw new Error('EACCES');
      },
    })).toThrow(SiteChromeConfigError);
    try {
      loadSiteChrome({
        env: chromeEnv({ SITE_CHROME_CONFIG: path }),
        readFileSync: () => {
          throw new Error('EACCES');
        },
      });
    } catch (error) {
      expect((error as SiteChromeConfigError).code).toBe('unreadable');
    }
  });

  it('throws on an empty file and on invalid JSON', () => {
    expect(() => parseSiteChromeJson('   ')).toThrow(SiteChromeConfigError);
    try {
      parseSiteChromeJson('');
    } catch (error) {
      expect((error as SiteChromeConfigError).code).toBe('empty');
    }
    try {
      parseSiteChromeJson('{');
    } catch (error) {
      expect((error as SiteChromeConfigError).code).toBe('invalid-json');
    }
  });

  it('rejects a URL in the env var instead of fetching it', () => {
    expect(() => loadSiteChrome({ env: chromeEnv({ SITE_CHROME_CONFIG: 'https://example.org/chrome.json' }) })).toThrow(
      /filesystem path/,
    );
  });

  it.each([
    [{ sky: true }, 'unknown field'],
    [{ presentation: 'branded' }, 'expected compact or brand'],
    [{ presentation: 'compact', header: { background: { color: 12 } } }, 'expected a color'],
    [{ presentation: 'compact', header: { groups: [{ label: 'Go', children: [{ label: 'X', href: 'javascript:alert(1)' }] }] } }, 'https URL'],
    [{ presentation: 'compact', header: { wordmarkFilter: { id: 'mark', matrix: '1 0 0 0 0' } } }, '20 numbers'],
    [{ presentation: 'compact', fonts: { faces: [{ family: 'A', style: 'normal', weight: 400, display: 'swap', src: '/fonts/a.woff2)</style>' }] } }, 'site path'],
    [{ presentation: 'brand', footer: { variant: 'brand' } }, 'copyrightHolder'],
    [{ presentation: 'compact', eventBar: { background: '#fff' } }, 'required'],
    [{ presentation: 'compact', eventBar: 'orange' }, 'expected an object or null'],
    [{ presentation: 'compact', header: { groups: [{ label: 'Go', children: [], activeWhen: { pathPrefix: ['/'] } }] } }, 'path prefix'],
  ])('rejects %j', (value, message) => {
    expect(() => parseSiteChrome(value)).toThrow(new RegExp(message));
  });
});

describe('omitted fields stay neutral', () => {
  it('does not invent a brand color when the header omits one', () => {
    const chrome = parseSiteChrome({ presentation: 'brand', header: { foreground: '#111111' } });
    expect(chrome.presentation).toBe('brand');
    expect(chrome.header.foreground).toBe('#111111');
    expect(chrome.header.background.color).toBe('#ffffff');
    expect(chrome.eventBar).toBeNull();
    expect(chrome.header.background.color).not.toBe('#1257db');
  });

  it('keeps an explicit null event bar as no recolor', () => {
    expect(parseSiteChrome({ presentation: 'compact', eventBar: null }).eventBar).toBeNull();
  });
});

describe('example install file', () => {
  it('contains no retired marks or page labels', () => {
    expect(readFileSync(EXAMPLE, 'utf8')).not.toMatch(RETIRED_RESIDUE);
  });

  it('ships every referenced asset, including icon aliases and the probe', () => {
    const example = JSON.parse(readFileSync(EXAMPLE, 'utf8'));
    const assets: string[] = [];
    function visit(value: unknown, key = '') {
      if (typeof value === 'string') {
        if (key === 'probeIcoRelativePath') assets.push(value);
        else if (value.startsWith('/') && key !== 'href' && key !== 'pathEquals' && key !== 'pathPrefix') {
          assets.push(value.slice(1));
        }
      } else if (Array.isArray(value)) {
        value.forEach((child) => visit(child, key));
      } else if (value && typeof value === 'object') {
        Object.entries(value).forEach(([childKey, child]) => visit(child, childKey));
      }
    }
    visit(example);
    expect(assets.length).toBeGreaterThan(0);
    for (const asset of assets) {
      expect(statSync(resolvePublicAsset(asset)).isFile(), asset).toBe(true);
    }
  });

  it('parses and carries the downstream choices outside code', () => {
    const text = readFileSync(EXAMPLE, 'utf8');
    const chrome = parseSiteChromeJson(text);
    expect(chrome.presentation).toBe('brand');
    expect(chrome.header.groups.map((group) => group.label)).toEqual(['Events', 'Get Involved', 'About']);
    expect(chrome.header.groups[0]?.children[0]?.href).toBe('https://example.invalid/events');
    expect(chrome.header.updatesCta?.label).toBe('Get 2027 updates');
    expect(chrome.header.wordmarkFilter?.matrix.split(/\s+/)).toHaveLength(20);
    expect(chrome.eventBar?.background).toBe('#b93800');
    expect(chrome.footer.useOnEventPages).toBe(true);
    expect(chrome.footer.copyrightHolder).toBe('Example Conference');
    expect(chrome.footer.partners).toHaveLength(2);
    expect(chrome.marquee).toEqual({ tile: 'compact', preferPlaceMarks: true });
    expect(chrome.marks['employer-17.example.invalid']).toBe('symbol');
    expect(chrome.icons?.recognizePathnames).toContain('/brand/conferenceos-favicon.ico');
    expect(fontFaceCss(chrome)).toContain('/fonts/montserrat-400.woff2');
    expect(text).toMatch(RESIDUE);
  });
});

describe('icon kit selection', () => {
  const chrome = parseSiteChromeJson(readFileSync(EXAMPLE, 'utf8'));

  it('returns null when the install has no kit', () => {
    expect(resolveChromeIcons({ faviconUrl: '/brand/conferenceos-favicon.ico' }, neutralSiteChrome())).toBeNull();
  });

  it('expands a recognized pathname and ignores every other URL', () => {
    const bundled = resolveChromeIcons({ faviconUrl: 'https://events.example/brand/conferenceos-favicon.ico' }, chrome);
    expect(bundled?.kind).toBe('bundle');
    expect(bundled?.icons.icon.length).toBeGreaterThan(1);
    expect(resolveChromeIcons({ faviconUrl: '/brand/other.svg' }, chrome)).toBeNull();
    expect(resolveChromeIcons({ faviconUrl: '' }, chrome)).toBeNull();
    expect(resolveChromeIcons({ faviconUrl: 'not a url' }, chrome)).toBeNull();
  });
});

function iconKit(probeIcoRelativePath: string) {
  return {
    recognizePathnames: ['/favicon.ico'],
    icon: [{ url: '/favicon.ico' }],
    apple: [{ url: '/apple-touch-icon.png' }],
    probeIcoRelativePath,
  };
}

describe('icons.probeIcoRelativePath segments', () => {
  it('accepts a nested public path and stores it unchanged', () => {
    const chrome = parseSiteChrome({
      presentation: 'compact',
      icons: iconKit('brand/conferenceos-favicon.ico'),
    });
    expect(chrome.icons?.probeIcoRelativePath).toBe('brand/conferenceos-favicon.ico');
  });

  it.each(['brand//favicon.ico', './favicon.ico', 'brand/./favicon.ico', 'brand/favicon.ico/'])(
    'rejects %s instead of normalizing it',
    (probe) => {
      expect(() => parseSiteChrome({ presentation: 'compact', icons: iconKit(probe) })).toThrow(
        /icons\.probeIcoRelativePath/,
      );
      try {
        parseSiteChrome({ presentation: 'compact', icons: iconKit(probe) });
      } catch (error) {
        expect((error as Error).message).not.toContain('brand/favicon.ico');
        expect((error as Error).message).not.toContain('favicon.ico"');
      }
    },
  );
});

describe('public asset paths', () => {
  it('stays inside public and rejects a traversal', () => {
    const abs = resolvePublicAsset('icons/favicon-default.ico');
    expect(abs.endsWith('/public/icons/favicon-default.ico')).toBe(true);
    expect(() => resolvePublicAsset('../package.json')).toThrow(SiteChromeConfigError);
    expect(() => resolvePublicAsset('/etc/passwd')).toThrow(SiteChromeConfigError);
  });
});
