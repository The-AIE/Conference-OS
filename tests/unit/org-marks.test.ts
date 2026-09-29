/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ORG_MARK_DOMAINS,
  ORG_MARK_KINDS,
  orgMarkDomain,
  orgMarkKind,
  orgMarkSrc,
} from '@/components/homepage/org-marks';
import { PlaceTriangleMap, type PlaceMapOrganization } from '@/components/homepage/place-triangle-map';

const MARKS_DIR = join(process.cwd(), 'public/org-marks');

function organization(id: string, name: string, sourceHref: string): PlaceMapOrganization {
  return {
    id,
    name,
    townKey: 'raleigh',
    townLabel: 'Raleigh',
    description: null,
    aiNote: null,
    aiSourceHref: null,
    sourceLabel: name,
    sourceHref,
  };
}

function summaryFor(host: ParentNode, name: string): HTMLElement {
  const summary = [...host.querySelectorAll('summary')].find((node) => node.textContent?.includes(name));
  expect(summary, name).toBeDefined();
  return summary as HTMLElement;
}

/** Text a sighted reader sees: sr-only nodes are in the SSR markup, not on screen. */
function visibleText(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  for (const hidden of clone.querySelectorAll('.sr-only')) hidden.remove();
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('org mark domain (#2100)', () => {
  it('strips one leading www and keeps every other subdomain', () => {
    expect(orgMarkDomain('https://www.fidelity.com/')).toBe('fidelity.com');
    expect(orgMarkDomain('https://WWW.Fidelity.COM/about')).toBe('fidelity.com');
    expect(orgMarkDomain('https://www.fidelity.com')).toBe('fidelity.com');
    expect(orgMarkDomain('https://jobs.fidelity.com/careers')).toBe('jobs.fidelity.com');
    expect(orgMarkDomain('https://www.cropscience.bayer.com/')).toBe('cropscience.bayer.com');
    expect(orgMarkDomain('https://www.www.fidelity.com/')).toBe('www.fidelity.com');
    expect(orgMarkDomain('https://fidelity.com:443/path?q=1')).toBe('fidelity.com');
    expect(orgMarkDomain('https://user:pass@www.fidelity.com/')).toBe('fidelity.com');
  });

  it('returns no mark for a missing, invalid, or unknown source', () => {
    expect(orgMarkDomain(null)).toBeNull();
    expect(orgMarkDomain(undefined)).toBeNull();
    expect(orgMarkDomain('')).toBeNull();
    expect(orgMarkDomain('   ')).toBeNull();
    expect(orgMarkDomain('fidelity.com')).toBeNull();
    expect(orgMarkDomain('not a url')).toBeNull();
    expect(orgMarkDomain('javascript:alert(1)')).toBeNull();
    expect(orgMarkDomain('ftp://fidelity.com/logo.svg')).toBeNull();
    expect(orgMarkDomain('http://localhost/')).toBeNull();

    expect(orgMarkSrc('https://www.fidelity.com/')).toBe('/org-marks/fidelity.com.svg');
    expect(orgMarkSrc('https://www.ncsecu.org/')).toBe('/org-marks/ncsecu.org.svg');
    expect(orgMarkSrc('https://jobs.fidelity.com/')).toBeNull();
    expect(orgMarkSrc('https://www.novonordisk.com/')).toBeNull();
    expect(orgMarkSrc('https://www.firstcitizens.com/')).toBeNull();
    expect(orgMarkSrc('https://www.bluecrossnc.com/')).toBeNull();
    expect(orgMarkSrc('https://www.pendo.io/')).toBeNull();
    expect(orgMarkSrc('https://www.sas.com/')).toBeNull();
    expect(orgMarkSrc(null)).toBeNull();
    expect(orgMarkSrc(undefined)).toBeNull();
    expect(orgMarkSrc('not a url')).toBeNull();
  });

  it('matches the committed public/org-marks directory', () => {
    const fromDisk = readdirSync(MARKS_DIR)
      .filter((name) => name.endsWith('.svg'))
      .map((name) => name.slice(0, -'.svg'.length))
      .sort();
    expect([...ORG_MARK_DOMAINS].sort()).toEqual(fromDisk);
    expect(fromDisk).toHaveLength(21);
    expect(Object.keys(ORG_MARK_KINDS).sort()).toEqual(fromDisk);
    const symbols = fromDisk.filter((domain) => orgMarkKind(`https://${domain}/`) === 'symbol');
    expect(symbols).toEqual(['db.com', 'epicgames.com', 'redhat.com']);
    expect(fromDisk.filter((domain) => orgMarkKind(`https://${domain}/`) === 'wordmark')).toHaveLength(18);
  });
});

// <style> is blocked outright: stylesheet text can hide url() or @import behind
// XML character references or CSS escapes that no text scan fully decodes.
const BLOCKED_ELEMENTS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'handler', 'style']);
// Any url() that is not a same-document #fragment is external (scheme, //host, or path).
const EXTERNAL_TEXT = [
  { label: 'external url() reference', pattern: /url\(\s*['"]?\s*(?!#)[^\s'")]/i },
  { label: '@import', pattern: /@import/i },
  { label: 'javascript: URL', pattern: /javascript:/i },
];

/**
 * Parses the SVG as XML and inspects elements and attributes by local name, so
 * a namespace prefix (`<svg:script>`, `svgns:href`) cannot hide a blocked node.
 * Text checks run on the raw file and again on the decoded text, so character
 * references (`&#117;rl(`) cannot hide an external reference.
 */
function svgSafetyIssues(text: string): string[] {
  const issues: string[] = [];
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) issues.push('doctype or entity declaration');
  if (/<!--/.test(text)) issues.push('comment');
  for (const { label, pattern } of EXTERNAL_TEXT) if (pattern.test(text)) issues.push(label);
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.getElementsByTagName('parsererror').length > 0) return [...issues, 'not well-formed XML'];
  const decodedText = doc.documentElement.textContent ?? '';
  for (const { label, pattern } of EXTERNAL_TEXT) {
    if (pattern.test(decodedText)) issues.push(`${label} (decoded text)`);
  }
  for (const element of Array.from(doc.getElementsByTagName('*'))) {
    const local = element.localName.toLowerCase();
    if (BLOCKED_ELEMENTS.has(local)) issues.push(`element ${element.tagName}`);
    for (const attr of Array.from(element.attributes)) {
      const name = attr.localName.toLowerCase();
      const value = attr.value.trim();
      if (name.startsWith('on')) issues.push(`handler ${attr.name}`);
      // Presentation attributes (fill, stroke, …) are CSS values too, so a CSS
      // escape (`\75 rl(`) can spell url() in any of them. Marks never need one.
      if (value.includes('\\')) issues.push(`CSS escape in ${attr.name}`);
      if (name === 'href' && !value.startsWith('#')) issues.push(`external ${attr.name}=${value}`);
      if (/javascript:|url\(\s*['"]?\s*(?!#)[^\s'")]/i.test(value)) {
        issues.push(`external reference in ${attr.name}`);
      }
    }
  }
  return issues;
}

describe('org mark SVG sanitizer (#2100)', () => {
  const files = readdirSync(MARKS_DIR).filter((name) => name.endsWith('.svg'));

  it('finds no script, handlers, foreignObject, or external references in any committed mark', () => {
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const text = readFileSync(join(MARKS_DIR, name), 'utf8');
      expect(Buffer.byteLength(text), name).toBeLessThanOrEqual(200 * 1024);
      expect(svgSafetyIssues(text), name).toEqual([]);
    }
  });

  it('rejects blocked content even behind a namespace prefix', () => {
    const wrap = (inner: string) =>
      `<svg:svg xmlns:svg="http://www.w3.org/2000/svg" xmlns:xl="http://www.w3.org/1999/xlink">${inner}</svg:svg>`;
    const dirty = {
      'prefixed script': wrap('<svg:script>alert(1)</svg:script>'),
      'prefixed foreignObject': wrap('<svg:foreignObject/>'),
      'plain script': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'handler attribute': wrap('<svg:rect onload="alert(1)"/>'),
      'prefixed external href': wrap('<svg:use xl:href="https://example.com/x.svg#a"/>'),
      'external url() fill': wrap('<svg:rect fill="url(https://example.com/p.svg#g)"/>'),
      'javascript href': wrap('<svg:a href="javascript:alert(1)"/>'),
      'entity declaration': '<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"/>',
      'external url() in <style>':
        '<svg xmlns="http://www.w3.org/2000/svg"><style>.mark { fill: url(https://example.com/p.svg#g); }</style><rect class="mark" width="10" height="10"/></svg>',
      '@import in prefixed <style>': wrap('<svg:style>@import "https://example.com/x.css";</svg:style>'),
      'char-ref url() in <style>':
        '<svg xmlns="http://www.w3.org/2000/svg"><style>.m{fill:&#117;rl(https://example.com/p.svg#g)}</style><rect class="m"/></svg>',
      'char-ref @import in <style>':
        '<svg xmlns="http://www.w3.org/2000/svg"><style>@&#105;mport "https://example.com/x.css";</style></svg>',
      'any <style> element': '<svg xmlns="http://www.w3.org/2000/svg"><style>.m{fill:#fff}</style></svg>',
      'char-ref url() in style attribute':
        '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:&#117;rl(https://example.com/p.svg#g)"/></svg>',
      'CSS escape in style attribute':
        '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:\\75 rl(https://example.com/p.svg#g)"/></svg>',
      'CSS escape in fill': '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="\\75 rl(https://example.com/p.svg#g)"/></svg>',
      'CSS escape in stroke': wrap('<svg:rect stroke="\\75 rl(https://example.com/p.svg#g)"/>'),
      'char-ref backslash in fill':
        '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="&#92;75 rl(https://example.com/p.svg#g)"/></svg>',
      'char-ref url() in text': '<svg xmlns="http://www.w3.org/2000/svg"><text>&#117;rl(https://e.com/x)</text></svg>',
      'external url() in CDATA style':
        '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[.m{fill:url( "//example.com/p.svg#g")}]]></style></svg>',
    };
    for (const [label, text] of Object.entries(dirty)) {
      expect(svgSafetyIssues(text), label).not.toEqual([]);
    }
    expect(svgSafetyIssues(wrap('<svg:path d="M0 0h1v1z" fill="url(#g)"/><svg:use xl:href="#a"/>'))).toEqual([]);
  });
});

function expectDecorativeImage(img: Element | null, src: string) {
  expect(img?.getAttribute('src')).toBe(src);
  expect(img?.getAttribute('alt')).toBe('');
  expect(img?.getAttribute('aria-hidden')).toBe('true');
  expect(img?.getAttribute('loading')).toBe('lazy');
  expect(img?.getAttribute('decoding')).toBe('async');
}

describe('PLACE town panel marks (#2100)', () => {
  it('hides a wordmark name, keeps a symbol name visible, and leaves text-only organizations as text', () => {
    const html = renderToStaticMarkup(
      createElement(PlaceTriangleMap, {
        sectors: [
          {
            label: 'Finance',
            organizations: [
              organization('fid', 'Fidelity Investments', 'https://www.fidelity.com/'),
              organization('epic', 'Epic Games', 'https://www.epicgames.com/'),
              organization('novo', 'Novo Nordisk', 'https://www.novonordisk.com/'),
              organization('jobs', 'Fidelity Jobs', 'https://jobs.fidelity.com/careers'),
              organization('bad', 'Broken Link Co', 'not a url'),
            ],
          },
        ],
      }),
    );
    const host = document.createElement('div');
    host.innerHTML = html;

    const fidelity = summaryFor(host, 'Fidelity Investments');
    expectDecorativeImage(fidelity.querySelector('img'), '/org-marks/fidelity.com.svg');
    expect(fidelity.querySelector('.sr-only')?.textContent).toBe('Fidelity Investments');
    expect(visibleText(fidelity)).toBe('');
    expect(fidelity.querySelector('img')?.parentElement?.getAttribute('title')).toBe('Fidelity Investments');
    expect(fidelity.textContent).toContain('Fidelity Investments');

    const epic = summaryFor(host, 'Epic Games');
    expectDecorativeImage(epic.querySelector('img'), '/org-marks/epicgames.com.svg');
    expect(epic.querySelector('.sr-only')).toBeNull();
    expect(visibleText(epic)).toBe('Epic Games');

    for (const name of ['Novo Nordisk', 'Fidelity Jobs', 'Broken Link Co']) {
      const summary = summaryFor(host, name);
      expect(summary.querySelector('img'), name).toBeNull();
      expect(summary.querySelector('.sr-only'), name).toBeNull();
      expect(visibleText(summary), name).toBe(name);
      expect(summary.textContent, name).toContain(name);
    }
  });
});
