/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/** Per-event theme configuration helpers. */

export const THEME_FONTS: Record<
  string,
  { label: string; family: string; googleCss?: string }
> = {
  geist: { label: 'Geist (default)', family: 'var(--font-geist-sans), sans-serif' },
  inter: {
    label: 'Inter',
    family: "'Inter', sans-serif",
    googleCss: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap',
  },
  'space-grotesk': {
    label: 'Space Grotesk',
    family: "'Space Grotesk', sans-serif",
    googleCss: 'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap',
  },
  montserrat: {
    label: 'Montserrat',
    family: "'Montserrat', sans-serif",
    googleCss: 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap',
  },
  'ibm-plex-sans': {
    label: 'IBM Plex Sans',
    family: "'IBM Plex Sans', sans-serif",
    googleCss: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap',
  },
  lora: {
    label: 'Lora (serif)',
    family: "'Lora', serif",
    googleCss: 'https://fonts.googleapis.com/css2?family=Lora:wght@400;500;600;700&display=swap',
  },
};

export const BUTTON_STYLES: Record<string, { label: string; radius: string | null }> = {
  pill: { label: 'Pill (default)', radius: null },
  rounded: { label: 'Rounded', radius: '0.5rem' },
  square: { label: 'Square', radius: '0.125rem' },
};

const HEX_RE = /^#([0-9a-f]{6})$/i;

export function isValidHex(c: string | null | undefined): c is string {
  return !!c && HEX_RE.test(c);
}

const IDENTITY_COLOR_TOKENS: ReadonlySet<string> = new Set([
  'primaryColor',
  'accentColor',
  'darkBg',
]);

/**
 * Own-key checks only: `in` would accept inherited prototype names
 * ("toString", "constructor") as valid font/button keys.
 *
 * Lives here — not in event-identity or design-contract — so both
 * consumers share one check without an import cycle.
 */
export function isValidIdentityToken(key: string, value: string): boolean {
  if (IDENTITY_COLOR_TOKENS.has(key)) return isValidHex(value);
  if (key === 'font') return Object.hasOwn(THEME_FONTS, value);
  if (key === 'buttonStyle') return Object.hasOwn(BUTTON_STYLES, value);
  return true;
}

/**
 * Named design-token presets for organizer branding.
 * Selecting a preset hydrates Event theme fields only — no themeId column.
 *
 * Launchpad darkBg is `#0b1426` (matches branding UI fallbacks and marketing
 * spec). Some seeds use `#0B1220`; those will not auto-match Launchpad until
 * the organizer re-applies the preset.
 */
export type ThemePresetId = 'launchpad' | 'dark' | 'minimal' | 'corporate';

export interface ThemePreset {
  id: ThemePresetId;
  label: string;
  description: string;
  themePrimaryColor: string;
  themeAccentColor: string;
  themeDarkBg: string;
  themeFont: string;
  themeButtonStyle: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'launchpad',
    label: 'Launchpad',
    description: 'Nebula Blue + Rocket Orange — the ConferenceOS default.',
    themePrimaryColor: '#307fe2',
    themeAccentColor: '#ef8b39',
    themeDarkBg: '#0b1426',
    themeFont: 'geist',
    themeButtonStyle: 'pill',
  },
  {
    id: 'dark',
    label: 'Dark Conference',
    description: 'High-contrast dark stage with indigo and cyan accents.',
    themePrimaryColor: '#818cf8',
    themeAccentColor: '#22d3ee',
    themeDarkBg: '#050505',
    themeFont: 'space-grotesk',
    themeButtonStyle: 'rounded',
  },
  {
    id: 'minimal',
    label: 'Clean & Minimal',
    description: 'Light editorial look with slate type and a soft blue accent.',
    themePrimaryColor: '#0f172a',
    themeAccentColor: '#2563eb',
    themeDarkBg: '#f8fafc',
    themeFont: 'inter',
    themeButtonStyle: 'square',
  },
  {
    id: 'corporate',
    label: 'Corporate',
    description: 'Professional B2B navy with a gold accent.',
    themePrimaryColor: '#1e3a5f',
    themeAccentColor: '#c9a227',
    themeDarkBg: '#0c1a2e',
    themeFont: 'ibm-plex-sans',
    themeButtonStyle: 'rounded',
  },
];

export function getThemePreset(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find((p) => p.id === id);
}

function normalizeHex(hex: string | null | undefined): string | null {
  if (!hex || !isValidHex(hex)) return null;
  return hex.toLowerCase();
}

/**
 * Best-effort: return the preset id when all five theme fields match a
 * preset exactly (hex case-insensitive). Null font/buttonStyle are treated
 * as Launchpad defaults (geist / pill) to match branding form semantics.
 */
export function matchThemePreset(fields: {
  themePrimaryColor?: string | null;
  themeAccentColor?: string | null;
  themeDarkBg?: string | null;
  themeFont?: string | null;
  themeButtonStyle?: string | null;
}): ThemePresetId | null {
  const primary = normalizeHex(fields.themePrimaryColor);
  const accent = normalizeHex(fields.themeAccentColor);
  const darkBg = normalizeHex(fields.themeDarkBg);
  if (!primary || !accent || !darkBg) return null;

  const font = fields.themeFont || 'geist';
  const buttonStyle = fields.themeButtonStyle || 'pill';

  for (const preset of THEME_PRESETS) {
    if (
      primary === preset.themePrimaryColor.toLowerCase() &&
      accent === preset.themeAccentColor.toLowerCase() &&
      darkBg === preset.themeDarkBg.toLowerCase() &&
      font === preset.themeFont &&
      buttonStyle === preset.themeButtonStyle
    ) {
      return preset.id;
    }
  }
  return null;
}

/** Darken a #rrggbb color by a factor (0–1). */
function darken(hex: string, factor = 0.15): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) =>
    Math.max(0, Math.round(((n >> shift) & 0xff) * (1 - factor)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

/** Lighten a #rrggbb color toward white by a factor (0–1). */
function lighten(hex: string, factor = 0.35): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => {
    const v = (n >> shift) & 0xff;
    return Math.min(255, Math.round(v + (255 - v) * factor))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

/** WCAG relative luminance of a #rrggbb color. */
function relativeLuminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channels = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * Picks black or white — whichever gives sufficient WCAG contrast — as
 * readable text on an arbitrary (e.g. organizer-set) background color.
 * Falls back to white for invalid input so callers can pass unchecked data.
 */
export function getReadableTextColor(hex: string | null | undefined): '#000000' | '#ffffff' {
  if (!isValidHex(hex)) return '#ffffff';
  const bgLum = relativeLuminance(hex);
  const contrastWithWhite = (1.05) / (bgLum + 0.05);
  const contrastWithBlack = (bgLum + 0.05) / 0.05;
  return contrastWithWhite >= contrastWithBlack ? '#ffffff' : '#000000';
}

interface ThemeFields {
  themePrimaryColor: string | null;
  themeAccentColor: string | null;
  themeDarkBg: string | null;
  themeFont: string | null;
  themeButtonStyle: string | null;
}

/** Build the scoped CSS override block for an event's theme. */
export function buildThemeCss(event: ThemeFields): string {
  const vars: string[] = [];

  if (isValidHex(event.themePrimaryColor)) {
    const p = event.themePrimaryColor;
    vars.push(
      `--color-nebula-500: ${p}`,
      `--color-nebula-600: ${darken(p, 0.15)}`,
      `--color-nebula-700: ${darken(p, 0.3)}`,
      `--color-nebula-400: ${lighten(p, 0.25)}`,
      `--color-nebula-300: ${lighten(p, 0.45)}`,
      `--color-nebula-200: ${lighten(p, 0.65)}`,
      `--color-nebula-100: ${lighten(p, 0.82)}`,
      `--color-nebula-50: ${lighten(p, 0.92)}`,
      `--color-nebula-900: ${darken(p, 0.55)}`
    );
  }
  if (isValidHex(event.themeAccentColor)) {
    const a = event.themeAccentColor;
    vars.push(
      `--color-rocket-500: ${a}`,
      `--color-rocket-600: ${darken(a, 0.15)}`,
      `--color-rocket-400: ${lighten(a, 0.2)}`,
      `--color-rocket-300: ${lighten(a, 0.45)}`,
      `--color-rocket-50: ${lighten(a, 0.92)}`
    );
  }
  if (isValidHex(event.themeDarkBg)) {
    const d = event.themeDarkBg;
    vars.push(
      `--color-space-900: ${d}`,
      `--color-space-800: ${lighten(d, 0.06)}`,
      `--color-space-700: ${lighten(d, 0.14)}`
    );
  }

  const font = event.themeFont ? THEME_FONTS[event.themeFont] : null;
  if (font) {
    vars.push(`--event-font: ${font.family}`);
  }

  let css = '';
  if (vars.length > 0) {
    css += `[data-event-theme] { ${vars.join('; ')}; }\n`;
  }
  if (font) {
    css += `[data-event-theme], [data-event-theme] body { font-family: ${font.family}; }\n`;
  }
  const btn = event.themeButtonStyle ? BUTTON_STYLES[event.themeButtonStyle] : null;
  if (btn?.radius) {
    css += `[data-event-theme] a.rounded-full, [data-event-theme] button.rounded-full { border-radius: ${btn.radius}; }\n`;
  }
  return css;
}
