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

/** Darken a #rrggbb color by a factor (0–1). */
export function darken(hex: string, factor = 0.15): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) =>
    Math.max(0, Math.round(((n >> shift) & 0xff) * (1 - factor)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

/** Lighten a #rrggbb color toward white by a factor (0–1). */
export function lighten(hex: string, factor = 0.35): string {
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
