/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Content-pack contract (issue #393). Pure parsing and rendering. The
 * filesystem loader lives in `content-pack-load.ts`. This module does not
 * read the environment and does not name a tenant.
 *
 * A pack is install content: prospectus copy, homepage section config, site
 * chrome, and static assets. It is not a place to set security headers,
 * auth routes, or secrets. Forbidden keys and forbidden filenames fail the
 * parse. They are not stripped and applied later.
 */

import {
  getHomepageSectionConfigSchema,
  parseHomepageSectionConfig,
} from '@/lib/homepage-config-schema';
import {
  HOMEPAGE_SECTION_KEY_PATTERN,
  MAX_HOMEPAGE_SECTION_KEY_LENGTH,
  MIN_HOMEPAGE_SECTION_KEY_LENGTH,
  isHomepageSectionType,
} from '@/lib/homepage-section-types';
import type { SiteChromeConfig } from '@/lib/site-chrome-config';

export const CONTENT_PACK_DIR_ENV = 'CONTENT_PACK_DIR';
export const CONTENT_PACK_GIT_URL_ENV = 'CONTENT_PACK_GIT_URL';
export const CONTENT_PACK_ASSET_PREFIX = '/content-pack';

/** Response CSP for a pack asset. The pack file cannot replace this value. */
export const CONTENT_PACK_ASSET_CSP =
  "default-src 'none'; script-src 'none'; style-src 'none'";

export const MAX_PACK_JSON_BYTES = 256 * 1024;
export const MAX_PROSPECTUS_BYTES = 512 * 1024;
export const MAX_HOMEPAGE_PACK_BYTES = 512 * 1024;
export const MAX_SITE_CHROME_PACK_BYTES = 256 * 1024;
export const MAX_CONTENT_PACK_ASSET_BYTES = 32 * 1024 * 1024;
export const MAX_CONTENT_PACK_NODES = 4_000;
export const MAX_CONTENT_PACK_ENTRIES = 8_000;
export const MAX_CONTENT_PACK_DEPTH = 16;
export const MAX_HOMEPAGE_PACK_SECTIONS = 40;
export const MAX_PROSPECTUS_SECTIONS = 16;

const FORBIDDEN_OVERRIDE_KEYS = new Set([
  'securityheaders',
  'headers',
  'contentsecuritypolicy',
  'content-security-policy',
  'auth',
  'clerk',
  'middleware',
  'authconfig',
  'protectedroutes',
  'env',
  'csp',
]);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const CONTENT_PACK_ASSET_TYPES: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export class ContentPackError extends Error {
  readonly code:
    | 'invalid'
    | 'missing'
    | 'unreadable'
    | 'not-directory'
    | 'malformed'
    | 'forbidden'
    | 'escape'
    | 'conflict';

  constructor(code: ContentPackError['code'], message: string) {
    super(message);
    this.name = 'ContentPackError';
    this.code = code;
  }
}

export type ProspectusStat = { value: string; label: string };
export type ProspectusPackage = {
  name: string;
  tagline: string;
  inventory: string;
  benefits: string[];
  passes: number;
  scholarships: number;
};
export type ProspectusTrack = { name: string; description: string };
export type ProspectusDay = { date: string; title: string; items: string[] };
export type ProspectusListItem = { title: string; detail: string };

export type ProspectusSection =
  | { kind: 'prose'; id: string; heading: string; paragraphs: string[] }
  | {
      kind: 'stats';
      id: string;
      heading: string;
      eyebrow: string | null;
      stats: ProspectusStat[];
      note: string | null;
    }
  | { kind: 'packages'; id: string; heading: string; packages: ProspectusPackage[] }
  | { kind: 'tracks'; id: string; heading: string; tracks: ProspectusTrack[] }
  | { kind: 'days'; id: string; heading: string; days: ProspectusDay[] }
  | { kind: 'list'; id: string; heading: string; items: ProspectusListItem[] };

export type ProspectusDocument = {
  eventSlug: string;
  title: string;
  eyebrow: string;
  lede: string;
  dates: string;
  hero: { src: string; alt: string } | null;
  contact: { label: string; href: string; note: string };
  nav: { id: string; label: string }[];
  sections: ProspectusSection[];
  pdf: 'database' | 'withheld';
  withheldPdf: {
    title: string;
    message: string;
    prospectusLabel: string;
    contactLabel: string;
  } | null;
};

export type HomepagePackSection = {
  key: string;
  type: string;
  isVisible: boolean;
  config: Readonly<Record<string, unknown>>;
};

export type HomepagePack = {
  version: 1;
  sections: HomepagePackSection[];
};

export type ContentPackManifest = {
  id: string;
  siteChrome: string | null;
  homepage: string | null;
  assets: string | null;
  prospectus: Record<string, string>;
};

export type ContentPack = {
  configured: boolean;
  id: string | null;
  siteChrome: SiteChromeConfig | null;
  homepage: HomepagePack | null;
  prospectuses: Readonly<Record<string, ProspectusDocument>>;
  assets: string | null;
};

const PACK_KEYS = ['schemaVersion', 'id', 'siteChrome', 'homepage', 'assets', 'prospectus'] as const;
const SECTION_COMMON = ['kind', 'id', 'heading'] as const;

export function neutralContentPack(): ContentPack {
  return {
    configured: false,
    id: null,
    siteChrome: null,
    homepage: null,
    prospectuses: {},
    assets: null,
  };
}

export function prospectusFor(pack: ContentPack, eventSlug: string): ProspectusDocument | null {
  if (!pack.configured) return null;
  if (!Object.hasOwn(pack.prospectuses, eventSlug)) return null;
  return pack.prospectuses[eventSlug] ?? null;
}

/**
 * Database pricing, inventory, and the prospectus PDF are public only when
 * this event's pack prospectus sets `pdf` to `database`. No pack, a missing
 * entry, and `pdf: "withheld"` keep those terms private. There is no
 * per-event column for the switch. `showProspectusAvailability` only labels
 * remaining counts on a prospectus that is already published.
 */
export function commercialProspectusPublished(pack: ContentPack, eventSlug: string): boolean {
  return prospectusFor(pack, eventSlug)?.pdf === 'database';
}

export const UNPUBLISHED_PROSPECTUS_MESSAGE =
  'Our team shares package details directly. Get in touch to hear what fits.';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderWithheldProspectusHtml(doc: ProspectusDocument, eventSlug: string): string {
  if (doc.pdf !== 'withheld' || !doc.withheldPdf) {
    throw new ContentPackError('invalid', 'withheld prospectus PDF requires withheldPdf copy');
  }
  const pdf = doc.withheldPdf;
  const pageHref = `/events/${encodeURIComponent(eventSlug)}/sponsors/prospectus`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(pdf.title)}</title></head><body><main><h1>${escapeHtml(pdf.title)}</h1><p>${escapeHtml(pdf.message)}</p><p><a href="${escapeHtml(pageHref)}">${escapeHtml(pdf.prospectusLabel)}</a></p><p><a href="${escapeHtml(doc.contact.href)}">${escapeHtml(pdf.contactLabel)}</a></p></main></body></html>`;
}

/** 410 HTML for an event whose commercial prospectus is not published. */
export function renderUnpublishedProspectusHtml(eventSlug: string): string {
  const title = 'Sponsorship opportunities';
  const pageHref = `/events/${encodeURIComponent(eventSlug)}/sponsors/prospectus`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(UNPUBLISHED_PROSPECTUS_MESSAGE)}</p><p><a href="${escapeHtml(pageHref)}">View sponsorship opportunities</a></p></main></body></html>`;
}

export function assetContentType(fileName: string): string | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 1) return null;
  return CONTENT_PACK_ASSET_TYPES[fileName.slice(dot).toLowerCase()] ?? null;
}

export function isForbiddenBasename(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  return (
    lower === 'security-headers.json' ||
    lower === 'security-headers.js' ||
    lower === 'security-headers.mjs' ||
    lower === 'security-headers.ts' ||
    lower === 'headers.json' ||
    lower === 'auth.json' ||
    lower === 'auth.js' ||
    lower === 'auth.ts' ||
    lower === 'auth.config.ts' ||
    lower === 'clerk.json' ||
    lower === 'middleware.ts' ||
    lower === 'middleware.js' ||
    lower === 'vercel.json' ||
    lower === 'next.config.js' ||
    lower === 'next.config.ts' ||
    lower === 'next.config.mjs'
  );
}

export function isSafeRelative(value: string): boolean {
  if (!value || value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  // `#` and `?` are a fragment and a query. `%` is a percent-escape, so the
  // browser requests a different path than the literal filename.
  if (value.includes('#') || value.includes('?') || value.includes('%')) return false;
  const parts = value.split('/');
  return parts.every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function fail(code: ContentPackError['code'], message: string): never {
  throw new ContentPackError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_OVERRIDE_KEYS.has(key.toLowerCase());
}

export function assertNodeBudget(value: unknown, label: string): void {
  let nodes = 0;
  const visit = (current: unknown): void => {
    nodes += 1;
    if (nodes > MAX_CONTENT_PACK_NODES) {
      fail('invalid', `${label} has too many fields`);
    }
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (!isRecord(current)) return;
    for (const key of Object.keys(current)) visit(current[key]);
  };
  visit(value);
}

export function assertNoOverrideKeys(value: unknown, label: string): void {
  const visit = (current: unknown, path: string): void => {
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }
    if (!isRecord(current)) return;
    for (const key of Object.keys(current)) {
      if (DANGEROUS_KEYS.has(key)) {
        fail('invalid', `${path}.${key}: content pack field is not allowed`);
      }
      if (isForbiddenKey(key)) {
        fail(
          'forbidden',
          `${path}.${key}: content pack cannot override security headers or auth config`,
        );
      }
      visit(current[key], `${path}.${key}`);
    }
  };
  visit(value, label);
}

export function parseJsonText(text: string, label: string): unknown {
  if (typeof text !== 'string' || text.trim().length === 0) {
    fail('malformed', `${label} is empty`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid JSON';
    fail('malformed', `${label} is not valid JSON (${detail})`);
  }
  assertNodeBudget(value, label);
  assertNoOverrideKeys(value, label);
  return value;
}

function rejectUnknown(obj: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) fail('invalid', `${path}.${key}: content pack field is not allowed`);
    if (isForbiddenKey(key)) {
      fail('forbidden', `${path}.${key}: content pack cannot override security headers or auth config`);
    }
    if (!allowed.includes(key)) fail('invalid', `${path}.${key}: unknown field`);
  }
}

function plainText(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string') fail('invalid', `${path}: expected a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) fail('invalid', `${path}: expected a short string`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed) || trimmed.includes('<') || trimmed.includes('>')) {
    fail('invalid', `${path}: expected plain text`);
  }
  return trimmed;
}

function optionalText(value: unknown, path: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  return plainText(value, path, max);
}

function httpsOrMailtoOrPath(value: unknown, path: string): string {
  const raw = plainText(value, path, 500);
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('..') && /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(raw)) {
    return raw;
  }
  if (raw.startsWith('mailto:')) {
    const rest = raw.slice('mailto:'.length);
    if (rest && !/[\s<>"]/.test(rest)) return raw;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail('invalid', `${path}: expected an https URL, a mailto, or a site path`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    fail('invalid', `${path}: expected an https URL, a mailto, or a site path`);
  }
  return raw;
}

function heroSrc(value: unknown, path: string): string {
  const raw = plainText(value, path, 500);
  if (raw.startsWith(`${CONTENT_PACK_ASSET_PREFIX}/`)) {
    const rel = raw.slice(CONTENT_PACK_ASSET_PREFIX.length + 1);
    if (!isSafeRelative(rel) || assetContentType(rel) === null) {
      fail('invalid', `${path}: expected a served content-pack asset`);
    }
    return raw;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail('invalid', `${path}: expected a content-pack asset path or an https URL`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    fail('invalid', `${path}: expected a content-pack asset path or an https URL`);
  }
  return raw;
}

function wholeNumber(value: unknown, path: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    fail('invalid', `${path}: expected a whole number`);
  }
  return value;
}

function stringList(value: unknown, path: string, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxItems) {
    fail('invalid', `${path}: expected a short list`);
  }
  return value.map((item, index) => plainText(item, `${path}[${index}]`, maxLen));
}

function sectionId(value: unknown, path: string): string {
  const id = plainText(value, path, 41);
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(id)) fail('invalid', `${path}: expected a section id`);
  return id;
}

function configRelative(value: unknown, path: string, prefix: 'config' | 'content'): string {
  if (typeof value !== 'string' || !isSafeRelative(value) || !value.endsWith('.json') || !value.startsWith(`${prefix}/`)) {
    fail('invalid', `${path}: expected a ${prefix}/ JSON path`);
  }
  return value;
}

function assetDir(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(value)) {
    fail('invalid', 'assets: expected a single directory name');
  }
  if (value === 'config' || value === 'content' || value === 'docs') {
    fail('invalid', 'assets: directory name is reserved');
  }
  return value;
}

function eventSlug(value: unknown, path: string): string {
  const slug = plainText(value, path, 80);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) fail('invalid', `${path}: expected an event slug`);
  return slug;
}

export function parsePackManifest(value: unknown): ContentPackManifest {
  if (!isRecord(value)) fail('invalid', 'pack.json: expected an object');
  rejectUnknown(value, PACK_KEYS, 'pack.json');
  if (value.schemaVersion !== 1) fail('invalid', 'pack.json schemaVersion must be 1');
  const id = plainText(value.id, 'pack.json id', 64);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(id)) {
    fail('invalid', 'pack.json id: expected a short id');
  }
  const siteChrome = Object.hasOwn(value, 'siteChrome') ? configRelative(value.siteChrome, 'pack.json siteChrome', 'config') : null;
  const homepage = Object.hasOwn(value, 'homepage') ? configRelative(value.homepage, 'pack.json homepage', 'config') : null;
  const assets = Object.hasOwn(value, 'assets') ? assetDir(value.assets) : null;
  const prospectus: Record<string, string> = {};
  if (Object.hasOwn(value, 'prospectus')) {
    if (!isRecord(value.prospectus)) fail('invalid', 'pack.json prospectus: expected an object');
    const entries = Object.entries(value.prospectus);
    if (entries.length > 50) fail('invalid', 'pack.json prospectus: too many entries');
    for (const [slug, rel] of entries) {
      // Do not trim. ` summit` and `summit` would otherwise become one key,
      // and the second document would replace the first without a validation error.
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        fail('invalid', 'pack.json prospectus key: expected an event slug');
      }
      prospectus[slug] = configRelative(rel, `pack.json prospectus.${slug}`, 'content');
    }
  }
  return { id, siteChrome, homepage, assets, prospectus };
}

function parseSection(value: unknown, index: number): ProspectusSection {
  const path = `prospectus.sections[${index}]`;
  if (!isRecord(value)) fail('invalid', `${path}: expected an object`);
  const id = sectionId(value.id, `${path}.id`);
  const heading = plainText(value.heading, `${path}.heading`, 200);
  const kind = value.kind;
  if (kind === 'prose') {
    rejectUnknown(value, [...SECTION_COMMON, 'paragraphs'], path);
    return { kind, id, heading, paragraphs: stringList(value.paragraphs, `${path}.paragraphs`, 8, 2_000) };
  }
  if (kind === 'stats') {
    rejectUnknown(value, [...SECTION_COMMON, 'eyebrow', 'stats', 'note'], path);
    if (!Array.isArray(value.stats) || value.stats.length < 1 || value.stats.length > 12) {
      fail('invalid', `${path}.stats: expected a short list`);
    }
    const stats = value.stats.map((item, statIndex) => {
      const statPath = `${path}.stats[${statIndex}]`;
      if (!isRecord(item)) fail('invalid', `${statPath}: expected an object`);
      rejectUnknown(item, ['value', 'label'], statPath);
      return {
        value: plainText(item.value, `${statPath}.value`, 40),
        label: plainText(item.label, `${statPath}.label`, 300),
      };
    });
    return {
      kind,
      id,
      heading,
      eyebrow: optionalText(value.eyebrow, `${path}.eyebrow`, 200),
      stats,
      note: optionalText(value.note, `${path}.note`, 500),
    };
  }
  if (kind === 'packages') {
    rejectUnknown(value, [...SECTION_COMMON, 'packages'], path);
    if (!Array.isArray(value.packages) || value.packages.length < 1 || value.packages.length > 12) {
      fail('invalid', `${path}.packages: expected a short list`);
    }
    const packages = value.packages.map((item, packageIndex) => {
      const packagePath = `${path}.packages[${packageIndex}]`;
      if (!isRecord(item)) fail('invalid', `${packagePath}: expected an object`);
      rejectUnknown(item, ['name', 'tagline', 'inventory', 'benefits', 'passes', 'scholarships'], packagePath);
      return {
        name: plainText(item.name, `${packagePath}.name`, 80),
        tagline: plainText(item.tagline, `${packagePath}.tagline`, 160),
        inventory: plainText(item.inventory, `${packagePath}.inventory`, 160),
        benefits: stringList(item.benefits, `${packagePath}.benefits`, 20, 400),
        passes: wholeNumber(item.passes, `${packagePath}.passes`, 10_000),
        scholarships: wholeNumber(item.scholarships, `${packagePath}.scholarships`, 10_000),
      };
    });
    return { kind, id, heading, packages };
  }
  if (kind === 'tracks') {
    rejectUnknown(value, [...SECTION_COMMON, 'tracks'], path);
    if (!Array.isArray(value.tracks) || value.tracks.length < 1 || value.tracks.length > 24) {
      fail('invalid', `${path}.tracks: expected a short list`);
    }
    const tracks = value.tracks.map((item, trackIndex) => {
      const trackPath = `${path}.tracks[${trackIndex}]`;
      if (!isRecord(item)) fail('invalid', `${trackPath}: expected an object`);
      rejectUnknown(item, ['name', 'description'], trackPath);
      return {
        name: plainText(item.name, `${trackPath}.name`, 80),
        description: plainText(item.description, `${trackPath}.description`, 400),
      };
    });
    return { kind, id, heading, tracks };
  }
  if (kind === 'days') {
    rejectUnknown(value, [...SECTION_COMMON, 'days'], path);
    if (!Array.isArray(value.days) || value.days.length < 1 || value.days.length > 8) {
      fail('invalid', `${path}.days: expected a short list`);
    }
    const days = value.days.map((item, dayIndex) => {
      const dayPath = `${path}.days[${dayIndex}]`;
      if (!isRecord(item)) fail('invalid', `${dayPath}: expected an object`);
      rejectUnknown(item, ['date', 'title', 'items'], dayPath);
      return {
        date: plainText(item.date, `${dayPath}.date`, 80),
        title: plainText(item.title, `${dayPath}.title`, 120),
        items: stringList(item.items, `${dayPath}.items`, 12, 500),
      };
    });
    return { kind, id, heading, days };
  }
  if (kind === 'list') {
    rejectUnknown(value, [...SECTION_COMMON, 'items'], path);
    if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 24) {
      fail('invalid', `${path}.items: expected a short list`);
    }
    const items = value.items.map((item, itemIndex) => {
      const itemPath = `${path}.items[${itemIndex}]`;
      if (!isRecord(item)) fail('invalid', `${itemPath}: expected an object`);
      rejectUnknown(item, ['title', 'detail'], itemPath);
      return {
        title: plainText(item.title, `${itemPath}.title`, 120),
        detail: plainText(item.detail, `${itemPath}.detail`, 400),
      };
    });
    return { kind, id, heading, items };
  }
  fail('invalid', `${path}.kind: unknown section`);
}

export function parseProspectusDocument(value: unknown, expectedSlug: string): ProspectusDocument {
  if (!isRecord(value)) fail('invalid', 'prospectus: expected an object');
  rejectUnknown(
    value,
    ['eventSlug', 'title', 'eyebrow', 'lede', 'dates', 'hero', 'contact', 'nav', 'sections', 'pdf', 'withheldPdf'],
    'prospectus',
  );
  const slug = eventSlug(value.eventSlug, 'prospectus.eventSlug');
  if (slug !== expectedSlug) fail('invalid', 'prospectus.eventSlug does not match the pack entry');
  const title = plainText(value.title, 'prospectus.title', 200);
  const eyebrow = plainText(value.eyebrow, 'prospectus.eyebrow', 200);
  const lede = plainText(value.lede, 'prospectus.lede', 2_000);
  const dates = plainText(value.dates, 'prospectus.dates', 300);
  let hero: ProspectusDocument['hero'] = null;
  if (Object.hasOwn(value, 'hero') && value.hero !== null) {
    if (!isRecord(value.hero)) fail('invalid', 'prospectus.hero: expected an object');
    rejectUnknown(value.hero, ['src', 'alt'], 'prospectus.hero');
    hero = {
      src: heroSrc(value.hero.src, 'prospectus.hero.src'),
      alt: plainText(value.hero.alt, 'prospectus.hero.alt', 300),
    };
  }
  if (!isRecord(value.contact)) fail('invalid', 'prospectus.contact: expected an object');
  rejectUnknown(value.contact, ['label', 'href', 'note'], 'prospectus.contact');
  const contact = {
    label: plainText(value.contact.label, 'prospectus.contact.label', 80),
    href: httpsOrMailtoOrPath(value.contact.href, 'prospectus.contact.href'),
    note: plainText(value.contact.note, 'prospectus.contact.note', 500),
  };
  if (!Array.isArray(value.nav) || value.nav.length > 16) fail('invalid', 'prospectus.nav: expected a short list');
  const nav = value.nav.map((item, index) => {
    const navPath = `prospectus.nav[${index}]`;
    if (!isRecord(item)) fail('invalid', `${navPath}: expected an object`);
    rejectUnknown(item, ['id', 'label'], navPath);
    return { id: sectionId(item.id, `${navPath}.id`), label: plainText(item.label, `${navPath}.label`, 80) };
  });
  if (!Array.isArray(value.sections) || value.sections.length < 1 || value.sections.length > MAX_PROSPECTUS_SECTIONS) {
    fail('invalid', 'prospectus.sections: expected a short list');
  }
  const sections = value.sections.map((item, index) => parseSection(item, index));
  const ids = new Set<string>();
  for (const section of sections) {
    if (ids.has(section.id)) fail('invalid', `prospectus section id is duplicated (${section.id})`);
    ids.add(section.id);
  }
  const navIds = new Set<string>();
  for (const item of nav) {
    if (navIds.has(item.id)) fail('invalid', `prospectus nav id is duplicated (${item.id})`);
    if (!ids.has(item.id)) fail('invalid', `prospectus nav id has no section (${item.id})`);
    navIds.add(item.id);
  }
  if (value.pdf !== 'database' && value.pdf !== 'withheld') {
    fail('invalid', 'prospectus.pdf: expected database or withheld');
  }
  let withheldPdf: ProspectusDocument['withheldPdf'] = null;
  if (value.pdf === 'withheld') {
    if (!isRecord(value.withheldPdf)) fail('invalid', 'prospectus.withheldPdf: expected an object');
    rejectUnknown(value.withheldPdf, ['title', 'message', 'prospectusLabel', 'contactLabel'], 'prospectus.withheldPdf');
    withheldPdf = {
      title: plainText(value.withheldPdf.title, 'prospectus.withheldPdf.title', 200),
      message: plainText(value.withheldPdf.message, 'prospectus.withheldPdf.message', 2_000),
      prospectusLabel: plainText(value.withheldPdf.prospectusLabel, 'prospectus.withheldPdf.prospectusLabel', 80),
      contactLabel: plainText(value.withheldPdf.contactLabel, 'prospectus.withheldPdf.contactLabel', 80),
    };
  } else if (Object.hasOwn(value, 'withheldPdf')) {
    fail('invalid', 'prospectus.withheldPdf: only allowed when pdf is withheld');
  }
  return { eventSlug: slug, title, eyebrow, lede, dates, hero, contact, nav, sections, pdf: value.pdf, withheldPdf };
}

function cloneConfig(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('invalid', `${path}: expected an object`);
  let cloned: unknown;
  try {
    cloned = JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    fail('malformed', `${path}: is not JSON data`);
  }
  if (!isRecord(cloned)) fail('invalid', `${path}: expected an object`);
  return cloned;
}

export function parseHomepageDocument(value: unknown): HomepagePack {
  if (!isRecord(value)) fail('invalid', 'homepage: expected an object');
  rejectUnknown(value, ['version', 'sections'], 'homepage');
  if (value.version !== 1) fail('invalid', 'homepage.version must be 1');
  if (!Array.isArray(value.sections) || value.sections.length < 1 || value.sections.length > MAX_HOMEPAGE_PACK_SECTIONS) {
    fail('invalid', 'homepage.sections: expected a short list');
  }
  const seen = new Set<string>();
  const sections: HomepagePackSection[] = [];
  for (let index = 0; index < value.sections.length; index += 1) {
    const path = `homepage.sections[${index}]`;
    const section = value.sections[index];
    if (!isRecord(section)) fail('invalid', `${path}: expected an object`);
    rejectUnknown(section, ['key', 'type', 'isVisible', 'config'], path);
    const key = plainText(section.key, `${path}.key`, MAX_HOMEPAGE_SECTION_KEY_LENGTH);
    if (key.length < MIN_HOMEPAGE_SECTION_KEY_LENGTH || !HOMEPAGE_SECTION_KEY_PATTERN.test(key)) {
      fail('invalid', `${path}.key: expected a section key`);
    }
    if (seen.has(key)) fail('invalid', `homepage section key is duplicated (${key})`);
    seen.add(key);
    if (!isHomepageSectionType(section.type)) fail('invalid', `${path}.type: unknown homepage section`);
    if (typeof section.isVisible !== 'boolean') fail('invalid', `${path}.isVisible: expected a boolean`);
    const config = cloneConfig(section.config, `${path}.config`);
    const schema = getHomepageSectionConfigSchema(section.type);
    if (schema) {
      const parsed = parseHomepageSectionConfig(section.type, config);
      if (!parsed) fail('malformed', `${path}.config: homepage section config is not valid`);
      sections.push({ key, type: section.type, isVisible: section.isVisible, config: parsed });
    } else {
      sections.push({ key, type: section.type, isVisible: section.isVisible, config });
    }
  }
  return { version: 1, sections };
}
