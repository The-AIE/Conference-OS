/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Install site chrome. Every visible choice (links, labels, colors, fonts,
 * logo, event bar) is a field. Omitted fields use the neutral product
 * palette. A file that is present but cannot be parsed is an error — the
 * loader in `site-chrome-load.ts` does not substitute this neutral value
 * for a file it could not read.
 *
 * This module does not read the filesystem and does not name a tenant.
 */

export type ChromeLink = {
  label: string;
  href: string;
  newTab: boolean;
};

export type ChromeGroup = {
  label: string;
  children: ChromeLink[];
  /** Extra paths that mark the group current, besides an exact child href. */
  activeWhen: { pathEquals: string[]; pathPrefix: string[] };
};

export type ChromeUtility = ChromeLink & {
  presentation: 'text' | 'icon';
  icon: 'bell' | 'mail' | null;
};

export type ChromePartner = {
  href: string;
  src: string;
  alt: string;
  imageClass: string;
};

export type ChromeFontFace = {
  family: string;
  style: 'normal' | 'italic';
  weight: number;
  display: 'auto' | 'block' | 'swap' | 'fallback' | 'optional';
  src: string;
};

export type ChromeIcon = { url: string; sizes?: string; type?: string };

export type SiteChromeIcons = {
  recognizePathnames: string[];
  icon: ChromeIcon[];
  apple: ChromeIcon[];
  /** Path under `public/`, or null when the legacy probe keeps the product ICO. */
  probeIcoRelativePath: string | null;
};

export type SiteChromeEventBar = {
  background: string;
  foreground: string;
  muted: string;
  hoverBackground: string;
  border: string;
  panelForeground: string;
  panelMuted: string;
  panelHoverBackground: string;
  panelBorder: string;
  panelBackground: string;
  formForeground: string;
  formBorder: string;
  registerFocusOutline: string;
};

export type SiteChromeConfig = {
  presentation: 'compact' | 'brand';
  header: {
    homeAriaLabel: string | null;
    logo: { src: string | null; alt: string; width: number; height: number };
    background: {
      color: string;
      image: string | null;
      size: string;
      position: string;
      repeat: string;
    };
    foreground: string;
    boxShadow: string | null;
    hoverBackground: string;
    focusOutline: string;
    dropdown: {
      background: string;
      foreground: string;
      mutedForeground: string;
      currentColor: string;
      hoverBackground: string;
      border: string;
      focusOutline: string;
    };
    search: { label: string; placeholder: string; border: string; hoverBackground: string };
    pill: { background: string; foreground: string; hoverBackground: string };
    mobile: {
      foreground: string;
      background: string;
      border: string;
      focusOutline: string;
      headingColor: string;
    };
    mobileAction: {
      background: string;
      foreground: string;
      hoverBackground: string;
      outlineForeground: string;
      outlineBorder: string;
      quietForeground: string;
      quietBorder: string;
    };
    directoryLink: { label: string; href: string } | null;
    groups: ChromeGroup[];
    utilities: ChromeUtility[];
    updatesCta: ChromeLink | null;
    mobileActions: ChromeUtility[];
    wordmarkFilter: { id: string; matrix: string } | null;
  };
  eventBar: SiteChromeEventBar | null;
  fonts: {
    body: string | null;
    heading: string | null;
    mono: string | null;
    faces: ChromeFontFace[];
  };
  footer: {
    variant: 'product' | 'brand';
    useOnEventPages: boolean;
    background: string;
    producedByLabel: string | null;
    partners: ChromePartner[];
    logo: { src: string; alt: string; imageClass: string } | null;
    defaultBlurb: string;
    defaultRegion: string;
    copyrightHolder: string | null;
    copyrightSuffix: string;
    backgroundImage: { mobileWebp: string; desktopWebp: string; fallback: string } | null;
    defaultColumns: ChromeGroup[];
    defaultLegal: ChromeLink[];
  };
  marquee: { tile: 'standard' | 'compact'; preferPlaceMarks: boolean };
  /** Host (no leading www) → mark kind. Empty means no committed marks. */
  marks: Record<string, 'wordmark' | 'symbol'>;
  icons: SiteChromeIcons | null;
};

export class SiteChromeConfigError extends Error {
  readonly code: 'missing' | 'unreadable' | 'not-file' | 'empty' | 'invalid-json' | 'invalid';

  constructor(code: SiteChromeConfigError['code'], message: string) {
    super(message);
    this.name = 'SiteChromeConfigError';
    this.code = code;
  }
}

const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9a-zA-Z\s.,/%]{1,80}\))$/;
const CSS_IDENT = /^[A-Za-z][A-Za-z0-9_-]{0,64}$/;
const FONT_FAMILY = /^[A-Za-z][A-Za-z0-9 -]{0,64}$/;
const CLASS_TOKEN = /^[A-Za-z0-9_:[\]/.% -]{0,120}$/;
const SITE_PATH = /^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PUBLIC_REL = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]+$/;

function fail(path: string, message: string): never {
  throw new SiteChromeConfigError('invalid', `${path}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectUnknown(obj: Record<string, unknown>, allowed: readonly string[], path: string) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`${path}.${key}`, 'unknown field');
  }
}

function color(value: unknown, path: string): string {
  if (typeof value !== 'string' || !COLOR.test(value)) fail(path, 'expected a color');
  return value;
}

function flag(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'expected a boolean');
  return value;
}

function text(value: unknown, path: string, max = 200): string {
  if (typeof value !== 'string') fail(path, 'expected a string');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f]/.test(trimmed)) {
    fail(path, 'expected a short label');
  }
  return trimmed;
}

function href(value: unknown, path: string): string {
  const raw = text(value, path, 500);
  if (raw.startsWith('/') && SITE_PATH.test(raw) && !raw.includes('..')) return raw;
  if (raw.startsWith('mailto:')) {
    const rest = raw.slice('mailto:'.length);
    if (rest && !/[\s<>"]/.test(rest)) return raw;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(path, 'expected an https URL, a mailto, or a site path');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    fail(path, 'expected an https URL, a mailto, or a site path');
  }
  return raw;
}

function assetPath(value: unknown, path: string): string {
  const raw = text(value, path, 300);
  if (!raw.startsWith('/') || raw.includes('..') || raw.includes('"') || raw.includes("'") || raw.includes('(') || raw.includes(')')) {
    fail(path, 'expected a site path');
  }
  if (!SITE_PATH.test(raw)) fail(path, 'expected a site path');
  return raw;
}

function link(value: unknown, path: string): ChromeLink {
  if (!isRecord(value)) fail(path, 'expected a link');
  rejectUnknown(value, ['label', 'href', 'newTab'], path);
  if (!Object.hasOwn(value, 'label') || !Object.hasOwn(value, 'href')) fail(path, 'label and href are required');
  return {
    label: text(value.label, `${path}.label`),
    href: href(value.href, `${path}.href`),
    newTab: Object.hasOwn(value, 'newTab') ? flag(value.newTab, `${path}.newTab`) : false,
  };
}

function group(value: unknown, path: string): ChromeGroup {
  if (!isRecord(value)) fail(path, 'expected a group');
  rejectUnknown(value, ['label', 'children', 'activeWhen'], path);
  if (!Object.hasOwn(value, 'label') || !Array.isArray(value.children)) fail(path, 'label and children are required');
  if (value.children.length > 40) fail(path, 'too many children');
  let activeWhen = { pathEquals: [] as string[], pathPrefix: [] as string[] };
  if (Object.hasOwn(value, 'activeWhen')) {
    const active = value.activeWhen;
    if (!isRecord(active)) fail(`${path}.activeWhen`, 'expected an object');
    rejectUnknown(active, ['pathEquals', 'pathPrefix'], `${path}.activeWhen`);
    const readPaths = (key: 'pathEquals' | 'pathPrefix') => {
      if (!Object.hasOwn(active, key)) return [] as string[];
      if (!Array.isArray(active[key]) || active[key].length > 20) fail(`${path}.activeWhen.${key}`, 'expected a short path list');
      return active[key].map((item, index) => {
        const entry = text(item, `${path}.activeWhen.${key}[${index}]`, 200);
        if (!entry.startsWith('/') || entry.includes('..') || entry.startsWith('//')) {
          fail(`${path}.activeWhen.${key}[${index}]`, 'expected a site path');
        }
        if (key === 'pathPrefix' && entry.length < 2) {
          fail(`${path}.activeWhen.${key}[${index}]`, 'expected a path prefix');
        }
        return entry;
      });
    };
    activeWhen = { pathEquals: readPaths('pathEquals'), pathPrefix: readPaths('pathPrefix') };
  }
  return {
    label: text(value.label, `${path}.label`),
    children: value.children.map((child, index) => link(child, `${path}.children[${index}]`)),
    activeWhen,
  };
}

function utility(value: unknown, path: string): ChromeUtility {
  if (!isRecord(value)) fail(path, 'expected a utility');
  rejectUnknown(value, ['label', 'href', 'newTab', 'presentation', 'icon'], path);
  const baseFields: Record<string, unknown> = {};
  for (const key of ['label', 'href', 'newTab'] as const) {
    if (Object.hasOwn(value, key)) baseFields[key] = value[key];
  }
  const base = link(baseFields, path);
  const presentation = Object.hasOwn(value, 'presentation') ? value.presentation : 'text';
  if (presentation !== 'text' && presentation !== 'icon') fail(`${path}.presentation`, 'expected text or icon');
  let icon: ChromeUtility['icon'] = null;
  if (Object.hasOwn(value, 'icon') && value.icon !== null) {
    if (value.icon !== 'bell' && value.icon !== 'mail') fail(`${path}.icon`, 'expected bell or mail');
    icon = value.icon;
  }
  if (presentation === 'icon' && !icon) fail(path, 'an icon utility needs an icon');
  return { ...base, presentation, icon };
}

const NEUTRAL: SiteChromeConfig = {
  presentation: 'compact',
  header: {
    homeAriaLabel: null,
    logo: { src: null, alt: '', width: 160, height: 32 },
    background: { color: '#ffffff', image: null, size: 'auto', position: 'center', repeat: 'no-repeat' },
    foreground: '#0f172a',
    boxShadow: null,
    hoverBackground: '#f1f5f9',
    focusOutline: '#1d4ed8',
    dropdown: {
      background: '#ffffff',
      foreground: '#0f172a',
      mutedForeground: '#475569',
      currentColor: '#1d4ed8',
      hoverBackground: '#f1f5f9',
      border: '#e2e8f0',
      focusOutline: '#1d4ed8',
    },
    search: { label: 'Search', placeholder: 'Search', border: '#cbd5e1', hoverBackground: '#f1f5f9' },
    pill: { background: '#0f172a', foreground: '#ffffff', hoverBackground: '#1e293b' },
    mobile: {
      foreground: '#0f172a',
      background: '#ffffff',
      border: '#e2e8f0',
      focusOutline: '#1d4ed8',
      headingColor: '#64748b',
    },
    mobileAction: {
      background: '#1d4ed8',
      foreground: '#ffffff',
      hoverBackground: '#1e40af',
      outlineForeground: '#1d4ed8',
      outlineBorder: '#93c5fd',
      quietForeground: '#0f172a',
      quietBorder: '#e2e8f0',
    },
    directoryLink: { label: 'Events', href: '/' },
    groups: [],
    utilities: [],
    updatesCta: null,
    mobileActions: [],
    wordmarkFilter: null,
  },
  eventBar: null,
  fonts: { body: null, heading: null, mono: null, faces: [] },
  footer: {
    variant: 'product',
    useOnEventPages: false,
    background: '#0b1426',
    producedByLabel: null,
    partners: [],
    logo: null,
    defaultBlurb: '',
    defaultRegion: '',
    copyrightHolder: null,
    copyrightSuffix: 'All rights reserved.',
    backgroundImage: null,
    defaultColumns: [],
    defaultLegal: [],
  },
  marquee: { tile: 'standard', preferPlaceMarks: false },
  marks: {},
  icons: null,
};

export function neutralSiteChrome(): SiteChromeConfig {
  return structuredClone(NEUTRAL);
}

function overlayHeader(base: SiteChromeConfig['header'], value: unknown): SiteChromeConfig['header'] {
  if (!isRecord(value)) fail('header', 'expected an object');
  rejectUnknown(value, [
    'homeAriaLabel', 'logo', 'background', 'foreground', 'boxShadow', 'hoverBackground', 'focusOutline',
    'dropdown', 'search', 'pill', 'mobile', 'mobileAction', 'directoryLink', 'groups', 'utilities',
    'updatesCta', 'mobileActions', 'wordmarkFilter',
  ], 'header');
  const next = structuredClone(base);
  if (Object.hasOwn(value, 'homeAriaLabel')) {
    next.homeAriaLabel = value.homeAriaLabel === null ? null : text(value.homeAriaLabel, 'header.homeAriaLabel');
  }
  if (Object.hasOwn(value, 'logo')) {
    if (!isRecord(value.logo)) fail('header.logo', 'expected an object');
    rejectUnknown(value.logo, ['src', 'alt', 'width', 'height'], 'header.logo');
    if (Object.hasOwn(value.logo, 'src')) {
      next.logo.src = value.logo.src === null ? null : assetPath(value.logo.src, 'header.logo.src');
    }
    if (Object.hasOwn(value.logo, 'alt')) next.logo.alt = typeof value.logo.alt === 'string' ? value.logo.alt.trim() : fail('header.logo.alt', 'expected a string');
    if (Object.hasOwn(value.logo, 'width')) {
      if (typeof value.logo.width !== 'number' || !Number.isInteger(value.logo.width) || value.logo.width < 1 || value.logo.width > 2000) {
        fail('header.logo.width', 'expected a pixel size');
      }
      next.logo.width = value.logo.width;
    }
    if (Object.hasOwn(value.logo, 'height')) {
      if (typeof value.logo.height !== 'number' || !Number.isInteger(value.logo.height) || value.logo.height < 1 || value.logo.height > 2000) {
        fail('header.logo.height', 'expected a pixel size');
      }
      next.logo.height = value.logo.height;
    }
  }
  if (Object.hasOwn(value, 'background')) {
    if (!isRecord(value.background)) fail('header.background', 'expected an object');
    rejectUnknown(value.background, ['color', 'image', 'size', 'position', 'repeat'], 'header.background');
    if (Object.hasOwn(value.background, 'color')) next.background.color = color(value.background.color, 'header.background.color');
    if (Object.hasOwn(value.background, 'image')) {
      next.background.image = value.background.image === null ? null : assetPath(value.background.image, 'header.background.image');
    }
    for (const key of ['size', 'position', 'repeat'] as const) {
      if (Object.hasOwn(value.background, key)) {
        const token = text(value.background[key], `header.background.${key}`, 40);
        if (!/^[a-z0-9% .-]+$/i.test(token)) fail(`header.background.${key}`, 'expected a CSS background token');
        next.background[key] = token;
      }
    }
  }
  const paint = (key: 'foreground' | 'hoverBackground' | 'focusOutline') => {
    if (Object.hasOwn(value, key)) next[key] = color(value[key], `header.${key}`);
  };
  paint('foreground');
  paint('hoverBackground');
  paint('focusOutline');
  if (Object.hasOwn(value, 'boxShadow')) {
    if (value.boxShadow === null) next.boxShadow = null;
    else {
      const shadow = text(value.boxShadow, 'header.boxShadow', 80);
      if (!/^[#a-zA-Z0-9().,/%\s-]+$/.test(shadow)) fail('header.boxShadow', 'expected a box-shadow');
      next.boxShadow = shadow;
    }
  }
  const paintBox = (
    key: 'dropdown' | 'search' | 'pill' | 'mobile' | 'mobileAction',
    fields: readonly string[],
  ) => {
    if (!Object.hasOwn(value, key)) return;
    if (!isRecord(value[key])) fail(`header.${key}`, 'expected an object');
    rejectUnknown(value[key] as Record<string, unknown>, fields, `header.${key}`);
    const target = next[key] as Record<string, string>;
    for (const field of fields) {
      if (Object.hasOwn(value[key] as object, field)) {
        target[field] = color((value[key] as Record<string, unknown>)[field], `header.${key}.${field}`);
      }
    }
  };
  paintBox('dropdown', ['background', 'foreground', 'mutedForeground', 'currentColor', 'hoverBackground', 'border', 'focusOutline']);
  if (Object.hasOwn(value, 'search')) {
    if (!isRecord(value.search)) fail('header.search', 'expected an object');
    rejectUnknown(value.search, ['label', 'placeholder', 'border', 'hoverBackground'], 'header.search');
    if (Object.hasOwn(value.search, 'label')) next.search.label = text(value.search.label, 'header.search.label');
    if (Object.hasOwn(value.search, 'placeholder')) next.search.placeholder = text(value.search.placeholder, 'header.search.placeholder', 120);
    if (Object.hasOwn(value.search, 'border')) next.search.border = color(value.search.border, 'header.search.border');
    if (Object.hasOwn(value.search, 'hoverBackground')) next.search.hoverBackground = color(value.search.hoverBackground, 'header.search.hoverBackground');
  }
  paintBox('pill', ['background', 'foreground', 'hoverBackground']);
  paintBox('mobile', ['foreground', 'background', 'border', 'focusOutline', 'headingColor']);
  paintBox('mobileAction', ['background', 'foreground', 'hoverBackground', 'outlineForeground', 'outlineBorder', 'quietForeground', 'quietBorder']);
  if (Object.hasOwn(value, 'directoryLink')) {
    next.directoryLink = value.directoryLink === null ? null : link(value.directoryLink, 'header.directoryLink');
  }
  if (Object.hasOwn(value, 'groups')) {
    if (!Array.isArray(value.groups) || value.groups.length > 20) fail('header.groups', 'expected a short group list');
    next.groups = value.groups.map((item, index) => group(item, `header.groups[${index}]`));
  }
  if (Object.hasOwn(value, 'utilities')) {
    if (!Array.isArray(value.utilities) || value.utilities.length > 12) fail('header.utilities', 'expected a short list');
    next.utilities = value.utilities.map((item, index) => utility(item, `header.utilities[${index}]`));
  }
  if (Object.hasOwn(value, 'mobileActions')) {
    if (!Array.isArray(value.mobileActions) || value.mobileActions.length > 12) fail('header.mobileActions', 'expected a short list');
    next.mobileActions = value.mobileActions.map((item, index) => utility(item, `header.mobileActions[${index}]`));
  }
  if (Object.hasOwn(value, 'updatesCta')) {
    next.updatesCta = value.updatesCta === null ? null : link(value.updatesCta, 'header.updatesCta');
  }
  if (Object.hasOwn(value, 'wordmarkFilter')) {
    if (value.wordmarkFilter === null) next.wordmarkFilter = null;
    else {
      if (!isRecord(value.wordmarkFilter)) fail('header.wordmarkFilter', 'expected an object');
      rejectUnknown(value.wordmarkFilter, ['id', 'matrix'], 'header.wordmarkFilter');
      const id = text(value.wordmarkFilter.id, 'header.wordmarkFilter.id', 64);
      if (!CSS_IDENT.test(id)) fail('header.wordmarkFilter.id', 'expected a CSS identifier');
      const matrix = text(value.wordmarkFilter.matrix, 'header.wordmarkFilter.matrix', 400);
      const parts = matrix.split(/\s+/);
      if (parts.length !== 20 || parts.some((part) => !/^-?\d+(?:\.\d+)?$/.test(part))) {
        fail('header.wordmarkFilter.matrix', 'expected 20 numbers');
      }
      next.wordmarkFilter = { id, matrix };
    }
  }
  return next;
}

const EVENT_BAR_FIELDS = [
  'background', 'foreground', 'muted', 'hoverBackground', 'border', 'panelForeground', 'panelMuted',
  'panelHoverBackground', 'panelBorder', 'panelBackground', 'formForeground', 'formBorder', 'registerFocusOutline',
] as const;

function parseEventBar(value: unknown): SiteChromeEventBar {
  if (!isRecord(value)) fail('eventBar', 'expected an object or null');
  rejectUnknown(value, EVENT_BAR_FIELDS, 'eventBar');
  const bar = {} as SiteChromeEventBar;
  for (const field of EVENT_BAR_FIELDS) {
    if (!Object.hasOwn(value, field)) fail(`eventBar.${field}`, 'required');
    bar[field] = color(value[field], `eventBar.${field}`);
  }
  return bar;
}

function parseFonts(base: SiteChromeConfig['fonts'], value: unknown): SiteChromeConfig['fonts'] {
  if (!isRecord(value)) fail('fonts', 'expected an object');
  rejectUnknown(value, ['body', 'heading', 'mono', 'faces'], 'fonts');
  const next = structuredClone(base);
  for (const key of ['body', 'heading', 'mono'] as const) {
    if (!Object.hasOwn(value, key)) continue;
    if (value[key] === null) {
      next[key] = null;
      continue;
    }
    const stack = text(value[key], `fonts.${key}`, 240);
    if (/[<>"{}]|<\/|url\s*\(/i.test(stack)) fail(`fonts.${key}`, 'expected a font stack');
    next[key] = stack;
  }
  if (Object.hasOwn(value, 'faces')) {
    if (!Array.isArray(value.faces) || value.faces.length > 20) fail('fonts.faces', 'expected a short list');
    next.faces = value.faces.map((face, index) => {
      const path = `fonts.faces[${index}]`;
      if (!isRecord(face)) fail(path, 'expected an object');
      rejectUnknown(face, ['family', 'style', 'weight', 'display', 'src'], path);
      for (const key of ['family', 'style', 'weight', 'display', 'src']) {
        if (!Object.hasOwn(face, key)) fail(`${path}.${key}`, 'required');
      }
      const family = text(face.family, `${path}.family`, 64);
      if (!FONT_FAMILY.test(family)) fail(`${path}.family`, 'expected a font family name');
      if (face.style !== 'normal' && face.style !== 'italic') fail(`${path}.style`, 'expected normal or italic');
      if (typeof face.weight !== 'number' || !Number.isInteger(face.weight) || face.weight < 1 || face.weight > 1000) {
        fail(`${path}.weight`, 'expected a font weight');
      }
      if (!['auto', 'block', 'swap', 'fallback', 'optional'].includes(String(face.display))) {
        fail(`${path}.display`, 'expected a font-display value');
      }
      const src = assetPath(face.src, `${path}.src`);
      if (!src.endsWith('.woff2')) fail(`${path}.src`, 'expected a woff2 path');
      return {
        family,
        style: face.style,
        weight: face.weight,
        display: face.display as ChromeFontFace['display'],
        src,
      };
    });
  }
  return next;
}

function parseFooter(base: SiteChromeConfig['footer'], value: unknown): SiteChromeConfig['footer'] {
  if (!isRecord(value)) fail('footer', 'expected an object');
  rejectUnknown(value, [
    'variant', 'useOnEventPages', 'background', 'producedByLabel', 'partners', 'logo', 'defaultBlurb',
    'defaultRegion', 'copyrightHolder', 'copyrightSuffix', 'backgroundImage', 'defaultColumns', 'defaultLegal',
  ], 'footer');
  const next = structuredClone(base);
  if (Object.hasOwn(value, 'variant')) {
    if (value.variant !== 'product' && value.variant !== 'brand') fail('footer.variant', 'expected product or brand');
    next.variant = value.variant;
  }
  if (Object.hasOwn(value, 'useOnEventPages')) next.useOnEventPages = flag(value.useOnEventPages, 'footer.useOnEventPages');
  if (Object.hasOwn(value, 'background')) next.background = color(value.background, 'footer.background');
  if (Object.hasOwn(value, 'producedByLabel')) {
    next.producedByLabel = value.producedByLabel === null ? null : text(value.producedByLabel, 'footer.producedByLabel');
  }
  if (Object.hasOwn(value, 'partners')) {
    if (!Array.isArray(value.partners) || value.partners.length > 12) fail('footer.partners', 'expected a short list');
    next.partners = value.partners.map((partner, index) => {
      const path = `footer.partners[${index}]`;
      if (!isRecord(partner)) fail(path, 'expected an object');
      rejectUnknown(partner, ['href', 'src', 'alt', 'imageClass'], path);
      for (const key of ['href', 'src', 'alt']) {
        if (!Object.hasOwn(partner, key)) fail(`${path}.${key}`, 'required');
      }
      const imageClass = Object.hasOwn(partner, 'imageClass') ? String(partner.imageClass) : '';
      if (!CLASS_TOKEN.test(imageClass)) fail(`${path}.imageClass`, 'expected a class list');
      return {
        href: href(partner.href, `${path}.href`),
        src: assetPath(partner.src, `${path}.src`),
        alt: text(partner.alt, `${path}.alt`),
        imageClass,
      };
    });
  }
  if (Object.hasOwn(value, 'logo')) {
    if (value.logo === null) next.logo = null;
    else {
      if (!isRecord(value.logo)) fail('footer.logo', 'expected an object');
      rejectUnknown(value.logo, ['src', 'alt', 'imageClass'], 'footer.logo');
      const imageClass = Object.hasOwn(value.logo, 'imageClass') ? String(value.logo.imageClass) : '';
      if (!CLASS_TOKEN.test(imageClass)) fail('footer.logo.imageClass', 'expected a class list');
      next.logo = {
        src: assetPath(value.logo.src, 'footer.logo.src'),
        alt: text(value.logo.alt, 'footer.logo.alt'),
        imageClass,
      };
    }
  }
  if (Object.hasOwn(value, 'defaultBlurb')) next.defaultBlurb = typeof value.defaultBlurb === 'string' ? value.defaultBlurb.trim() : fail('footer.defaultBlurb', 'expected a string');
  if (Object.hasOwn(value, 'defaultRegion')) next.defaultRegion = typeof value.defaultRegion === 'string' ? value.defaultRegion.trim() : fail('footer.defaultRegion', 'expected a string');
  if (Object.hasOwn(value, 'copyrightHolder')) {
    next.copyrightHolder = value.copyrightHolder === null ? null : text(value.copyrightHolder, 'footer.copyrightHolder');
  }
  if (Object.hasOwn(value, 'copyrightSuffix')) next.copyrightSuffix = text(value.copyrightSuffix, 'footer.copyrightSuffix');
  if (Object.hasOwn(value, 'backgroundImage')) {
    if (value.backgroundImage === null) next.backgroundImage = null;
    else {
      if (!isRecord(value.backgroundImage)) fail('footer.backgroundImage', 'expected an object');
      rejectUnknown(value.backgroundImage, ['mobileWebp', 'desktopWebp', 'fallback'], 'footer.backgroundImage');
      next.backgroundImage = {
        mobileWebp: assetPath(value.backgroundImage.mobileWebp, 'footer.backgroundImage.mobileWebp'),
        desktopWebp: assetPath(value.backgroundImage.desktopWebp, 'footer.backgroundImage.desktopWebp'),
        fallback: assetPath(value.backgroundImage.fallback, 'footer.backgroundImage.fallback'),
      };
    }
  }
  if (Object.hasOwn(value, 'defaultColumns')) {
    if (!Array.isArray(value.defaultColumns) || value.defaultColumns.length > 12) fail('footer.defaultColumns', 'expected a short list');
    next.defaultColumns = value.defaultColumns.map((item, index) => group(item, `footer.defaultColumns[${index}]`));
  }
  if (Object.hasOwn(value, 'defaultLegal')) {
    if (!Array.isArray(value.defaultLegal) || value.defaultLegal.length > 20) fail('footer.defaultLegal', 'expected a short list');
    next.defaultLegal = value.defaultLegal.map((item, index) => link(item, `footer.defaultLegal[${index}]`));
  }
  if (next.variant === 'brand' && !next.copyrightHolder) {
    fail('footer.copyrightHolder', 'required when footer.variant is brand');
  }
  return next;
}

function parseIcons(value: unknown): SiteChromeIcons {
  if (!isRecord(value)) fail('icons', 'expected an object or null');
  rejectUnknown(value, ['recognizePathnames', 'icon', 'apple', 'probeIcoRelativePath'], 'icons');
  if (!Array.isArray(value.recognizePathnames) || value.recognizePathnames.length < 1 || value.recognizePathnames.length > 20) {
    fail('icons.recognizePathnames', 'expected a short path list');
  }
  const recognizePathnames = value.recognizePathnames.map((item, index) => assetPath(item, `icons.recognizePathnames[${index}]`));
  const readIcons = (key: 'icon' | 'apple') => {
    if (!Array.isArray(value[key]) || value[key].length < 1 || value[key].length > 12) fail(`icons.${key}`, 'expected a short list');
    return value[key].map((item, index) => {
      const path = `icons.${key}[${index}]`;
      if (!isRecord(item)) fail(path, 'expected an object');
      rejectUnknown(item, ['url', 'sizes', 'type'], path);
      const icon: ChromeIcon = { url: assetPath(item.url, `${path}.url`) };
      if (Object.hasOwn(item, 'sizes')) icon.sizes = text(item.sizes, `${path}.sizes`, 32);
      if (Object.hasOwn(item, 'type')) {
        const type = text(item.type, `${path}.type`, 64);
        if (!/^image\/[a-z0-9.+-]+$/.test(type)) fail(`${path}.type`, 'expected an image mime type');
        icon.type = type;
      }
      return icon;
    });
  };
  let probeIcoRelativePath: string | null = null;
  if (Object.hasOwn(value, 'probeIcoRelativePath') && value.probeIcoRelativePath !== null) {
    const rel = text(value.probeIcoRelativePath, 'icons.probeIcoRelativePath', 200);
    // Reject empty and "." segments. Do not collapse them into a shorter path.
    const badSegment = rel.split('/').some((part) => part === '' || part === '.');
    if (!PUBLIC_REL.test(rel) || badSegment || !rel.endsWith('.ico')) {
      fail('icons.probeIcoRelativePath', 'expected a path under public ending in .ico');
    }
    probeIcoRelativePath = rel;
  }
  return { recognizePathnames, icon: readIcons('icon'), apple: readIcons('apple'), probeIcoRelativePath };
}

function parseMarks(value: unknown): SiteChromeConfig['marks'] {
  if (!isRecord(value)) fail('marks', 'expected an object');
  const keys = Object.keys(value);
  if (keys.length > 200) fail('marks', 'too many marks');
  const marks: SiteChromeConfig['marks'] = {};
  for (const key of keys) {
    if (!HOST.test(key)) fail(`marks.${key}`, 'expected a hostname');
    if (value[key] !== 'wordmark' && value[key] !== 'symbol') fail(`marks.${key}`, 'expected wordmark or symbol');
    marks[key] = value[key];
  }
  return marks;
}

/**
 * Parse an install file. Missing visual fields keep the neutral palette.
 * A wrong type, an unknown field, or a brand footer without a copyright
 * holder throws. This function never returns the neutral config for a
 * value it could not read.
 */
export function parseSiteChrome(value: unknown): SiteChromeConfig {
  if (!isRecord(value)) fail('(root)', 'expected an object');
  rejectUnknown(value, ['presentation', 'header', 'eventBar', 'fonts', 'footer', 'marquee', 'marks', 'icons'], '(root)');
  if (!Object.hasOwn(value, 'presentation')) fail('presentation', 'required');
  if (value.presentation !== 'compact' && value.presentation !== 'brand') {
    fail('presentation', 'expected compact or brand');
  }
  const next = neutralSiteChrome();
  next.presentation = value.presentation;
  if (Object.hasOwn(value, 'header')) next.header = overlayHeader(next.header, value.header);
  if (Object.hasOwn(value, 'eventBar')) next.eventBar = value.eventBar === null ? null : parseEventBar(value.eventBar);
  if (Object.hasOwn(value, 'fonts')) next.fonts = parseFonts(next.fonts, value.fonts);
  if (Object.hasOwn(value, 'footer')) next.footer = parseFooter(next.footer, value.footer);
  if (Object.hasOwn(value, 'marquee')) {
    if (!isRecord(value.marquee)) fail('marquee', 'expected an object');
    rejectUnknown(value.marquee, ['tile', 'preferPlaceMarks'], 'marquee');
    if (Object.hasOwn(value.marquee, 'tile')) {
      if (value.marquee.tile !== 'standard' && value.marquee.tile !== 'compact') fail('marquee.tile', 'expected standard or compact');
      next.marquee.tile = value.marquee.tile;
    }
    if (Object.hasOwn(value.marquee, 'preferPlaceMarks')) {
      next.marquee.preferPlaceMarks = flag(value.marquee.preferPlaceMarks, 'marquee.preferPlaceMarks');
    }
  }
  if (Object.hasOwn(value, 'marks')) next.marks = parseMarks(value.marks);
  if (Object.hasOwn(value, 'icons')) next.icons = value.icons === null ? null : parseIcons(value.icons);
  return next;
}

export function parseSiteChromeJson(text: string): SiteChromeConfig {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new SiteChromeConfigError('empty', 'site chrome file is empty');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid JSON';
    throw new SiteChromeConfigError('invalid-json', `site chrome file is not JSON (${detail})`);
  }
  return parseSiteChrome(value);
}

/** CSS variables for the public shell. Null stacks leave the product fonts. */
export function siteChromeFontStyle(chrome: SiteChromeConfig): Record<string, string> | undefined {
  const style: Record<string, string> = {};
  if (chrome.fonts.body) style['--site-chrome-body'] = chrome.fonts.body;
  if (chrome.fonts.heading) style['--site-chrome-heading'] = chrome.fonts.heading;
  if (chrome.fonts.mono) style['--site-chrome-mono'] = chrome.fonts.mono;
  return Object.keys(style).length > 0 ? style : undefined;
}

export function headerChromeStyle(chrome: SiteChromeConfig): Record<string, string> {
  const header = chrome.header;
  const image = header.background.image ? `url("${header.background.image}")` : 'none';
  const filter = header.wordmarkFilter ? `url("#${header.wordmarkFilter.id}")` : 'none';
  return {
    '--psc-fg': header.foreground,
    '--psc-bg': header.background.color,
    '--psc-bg-image': image,
    '--psc-bg-size': header.background.size,
    '--psc-bg-position': header.background.position,
    '--psc-bg-repeat': header.background.repeat,
    '--psc-shadow': header.boxShadow ?? 'none',
    '--psc-hover': header.hoverBackground,
    '--psc-focus': header.focusOutline,
    '--psc-logo-filter': filter,
    '--psc-drop-bg': header.dropdown.background,
    '--psc-drop-fg': header.dropdown.foreground,
    '--psc-drop-muted': header.dropdown.mutedForeground,
    '--psc-drop-current': header.dropdown.currentColor,
    '--psc-drop-hover': header.dropdown.hoverBackground,
    '--psc-drop-border': header.dropdown.border,
    '--psc-menu-fg': header.mobile.foreground,
    '--psc-menu-bg': header.mobile.background,
    '--psc-menu-border': header.mobile.border,
    '--psc-menu-focus': header.mobile.focusOutline,
    '--psc-menu-heading': header.mobile.headingColor,
    '--psc-pill-bg': header.pill.background,
    '--psc-pill-fg': header.pill.foreground,
    '--psc-pill-hover': header.pill.hoverBackground,
    '--psc-search-border': header.search.border,
    '--psc-search-hover': header.search.hoverBackground,
    '--psc-action-bg': header.mobileAction.background,
    '--psc-action-fg': header.mobileAction.foreground,
    '--psc-action-hover': header.mobileAction.hoverBackground,
    '--psc-action-outline-fg': header.mobileAction.outlineForeground,
    '--psc-action-outline-border': header.mobileAction.outlineBorder,
    '--psc-action-quiet-fg': header.mobileAction.quietForeground,
    '--psc-action-quiet-border': header.mobileAction.quietBorder,
    '--psc-drop-focus': header.dropdown.focusOutline,
  };
}

export function eventBarChromeStyle(bar: SiteChromeEventBar): Record<string, string> {
  return {
    '--site-event-bar-bg': bar.background,
    '--site-event-bar-fg': bar.foreground,
    '--site-event-bar-muted': bar.muted,
    '--site-event-bar-hover': bar.hoverBackground,
    '--site-event-bar-border': bar.border,
    '--site-event-bar-panel-fg': bar.panelForeground,
    '--site-event-bar-panel-muted': bar.panelMuted,
    '--site-event-bar-panel-hover': bar.panelHoverBackground,
    '--site-event-bar-panel-border': bar.panelBorder,
    '--site-event-bar-panel-bg': bar.panelBackground,
    '--site-event-bar-form-fg': bar.formForeground,
    '--site-event-bar-form-border': bar.formBorder,
    '--site-event-bar-register-focus': bar.registerFocusOutline,
  };
}

/** @font-face rules for faces the install listed. Empty when there are none. */
export function fontFaceCss(chrome: SiteChromeConfig): string {
  return chrome.fonts.faces.map((face) => (
    `@font-face{font-family:'${face.family}';font-style:${face.style};font-weight:${face.weight};font-display:${face.display};src:url("${face.src}") format("woff2");}`
  )).join('');
}

export type ChromeIconSelection =
  | { kind: 'bundle'; icons: { icon: ChromeIcon[]; apple: ChromeIcon[] } }
  | null;

/**
 * A stored favicon whose pathname is in the install's recognize list is the
 * install's icon kit. Anything else, including a missing kit, returns null
 * so the caller keeps the single-URL selection. No hostname is special.
 */
export function resolveChromeIcons(
  branding: { faviconUrl?: string | null },
  chrome: SiteChromeConfig,
): ChromeIconSelection {
  const kit = chrome.icons;
  if (!kit) return null;
  const raw = branding.faviconUrl?.trim();
  if (!raw) return null;
  let pathname: string;
  try {
    pathname = new URL(raw, 'https://icons.invalid').pathname;
  } catch {
    return null;
  }
  if (!kit.recognizePathnames.includes(pathname)) return null;
  return { kind: 'bundle', icons: { icon: kit.icon, apple: kit.apple } };
}
