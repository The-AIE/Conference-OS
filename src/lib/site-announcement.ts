/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pure, client-safe model for the optional site-wide announcement strip: the
 * view shape, preset palette, input validation, and the contrast rule. No
 * Prisma import, so the public banner, the admin form, the server action, and
 * the MCP tool all share one validator.
 */

import { validateNavHref } from '@/lib/nav-href-validate';

export const ANNOUNCEMENT_PRESETS = ['ORANGE', 'BLUE', 'NAVY', 'LIGHT', 'GREEN', 'CUSTOM'] as const;
export type AnnouncementPreset = (typeof ANNOUNCEMENT_PRESETS)[number];
export const ANNOUNCEMENT_ALIGNS = ['CENTER', 'LEFT'] as const;
export type AnnouncementAlign = (typeof ANNOUNCEMENT_ALIGNS)[number];

export const ANNOUNCEMENT_MAX = { headline: 80, message: 200, detail: 80, linkLabel: 40, linkHref: 2048 } as const;
/** WCAG AA for normal text. */
export const ANNOUNCEMENT_MIN_CONTRAST = 4.5;

export const PRESET_COLORS: Record<Exclude<AnnouncementPreset, 'CUSTOM'>, { background: string; text: string }> = {
  ORANGE: { background: '#EF8B39', text: '#0F172A' },
  BLUE: { background: '#0055FF', text: '#FFFFFF' },
  NAVY: { background: '#0F172A', text: '#FFFFFF' },
  LIGHT: { background: '#F1F5F9', text: '#0F172A' },
  GREEN: { background: '#15803D', text: '#FFFFFF' },
};

export interface SiteAnnouncementView {
  enabled: boolean;
  headline: string | null;
  message: string | null;
  detail: string | null;
  linkLabel: string | null;
  linkHref: string | null;
  preset: AnnouncementPreset;
  backgroundColor: string | null;
  textColor: string | null;
  align: AnnouncementAlign;
}

export const EMPTY_SITE_ANNOUNCEMENT: SiteAnnouncementView = {
  enabled: false,
  headline: null,
  message: null,
  detail: null,
  linkLabel: null,
  linkHref: null,
  preset: 'ORANGE',
  backgroundColor: null,
  textColor: null,
  align: 'CENTER',
};

const HEX = /^#[0-9a-f]{6}$/i;

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The colors the strip renders with: the preset's, or the custom pair. */
export function resolveAnnouncementColors(view: Pick<SiteAnnouncementView, 'preset' | 'backgroundColor' | 'textColor'>): {
  background: string;
  text: string;
} {
  if (view.preset !== 'CUSTOM') return PRESET_COLORS[view.preset];
  if (view.backgroundColor && view.textColor && HEX.test(view.backgroundColor) && HEX.test(view.textColor)) {
    return { background: view.backgroundColor, text: view.textColor };
  }
  return PRESET_COLORS.ORANGE;
}

/** True when the strip has something to show: enabled, with any text. */
export function hasAnnouncementContent(view: SiteAnnouncementView): boolean {
  return view.enabled && Boolean(view.headline || view.message || view.detail);
}

export type SiteAnnouncementPatch = Partial<SiteAnnouncementView>;
export type SiteAnnouncementParse = { ok: true; value: SiteAnnouncementPatch } | { ok: false; error: string };

const TEXT_FIELDS = ['headline', 'message', 'detail', 'linkLabel'] as const;

/**
 * Parse a partial update. Omitted keys are left alone; null or a blank string
 * clears a text field. Returns only the keys that were sent.
 */
export function parseSiteAnnouncementPatch(raw: Record<string, unknown>): SiteAnnouncementParse {
  const value: SiteAnnouncementPatch = {};

  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return { ok: false, error: 'enabled must be true or false.' };
    value.enabled = raw.enabled;
  }

  for (const key of TEXT_FIELDS) {
    const input = raw[key];
    if (input === undefined) continue;
    if (input !== null && typeof input !== 'string') return { ok: false, error: `${key} must be text or null.` };
    const text = (input ?? '').trim();
    if (text.length > ANNOUNCEMENT_MAX[key]) {
      return { ok: false, error: `${key} must be ${ANNOUNCEMENT_MAX[key]} characters or fewer.` };
    }
    value[key] = text === '' ? null : text;
  }

  if (raw.linkHref !== undefined) {
    if (raw.linkHref !== null && typeof raw.linkHref !== 'string') {
      return { ok: false, error: 'linkHref must be text or null.' };
    }
    const href = (raw.linkHref ?? '').trim();
    if (href.length > ANNOUNCEMENT_MAX.linkHref) {
      return { ok: false, error: `linkHref must be ${ANNOUNCEMENT_MAX.linkHref} characters or fewer.` };
    }
    if (href === '') {
      value.linkHref = null;
    } else {
      // Local paths are internal links; anything else must be absolute https.
      if (!href.startsWith('/') && !href.startsWith('https://')) {
        return { ok: false, error: 'linkHref must be a path starting with / or an https:// URL.' };
      }
      const check = validateNavHref('SITE', href, !href.startsWith('/'));
      if (!check.ok) return { ok: false, error: `linkHref is not allowed: ${check.reason}` };
      value.linkHref = href;
    }
  }

  if (raw.preset !== undefined) {
    if (!ANNOUNCEMENT_PRESETS.includes(raw.preset as AnnouncementPreset)) {
      return { ok: false, error: `preset must be one of ${ANNOUNCEMENT_PRESETS.join(', ')}.` };
    }
    value.preset = raw.preset as AnnouncementPreset;
  }
  if (raw.align !== undefined) {
    if (!ANNOUNCEMENT_ALIGNS.includes(raw.align as AnnouncementAlign)) {
      return { ok: false, error: `align must be one of ${ANNOUNCEMENT_ALIGNS.join(', ')}.` };
    }
    value.align = raw.align as AnnouncementAlign;
  }

  for (const key of ['backgroundColor', 'textColor'] as const) {
    const input = raw[key];
    if (input === undefined) continue;
    if (input === null || (typeof input === 'string' && input.trim() === '')) {
      value[key] = null;
      continue;
    }
    if (typeof input !== 'string' || !HEX.test(input.trim())) {
      return { ok: false, error: `${key} must be a 6-digit hex color like #EF8B39.` };
    }
    value[key] = input.trim().toUpperCase();
  }

  return { ok: true, value };
}

/**
 * Rules that depend on the merged result, run after a patch is applied to the
 * stored view: a link needs both halves, an enabled strip needs text, and a
 * custom pair must be readable.
 */
export function validateAnnouncementResult(view: SiteAnnouncementView): string | null {
  if (Boolean(view.linkLabel) !== Boolean(view.linkHref)) {
    return 'linkLabel and linkHref go together: set both or neither.';
  }
  if (view.enabled && !(view.headline || view.message || view.detail)) {
    return 'An enabled announcement needs a headline, message, or detail.';
  }
  if (view.preset === 'CUSTOM') {
    if (!view.backgroundColor || !view.textColor) {
      return 'preset CUSTOM needs both backgroundColor and textColor.';
    }
    const ratio = contrastRatio(view.backgroundColor, view.textColor);
    if (ratio < ANNOUNCEMENT_MIN_CONTRAST) {
      return `Text and background contrast is ${ratio.toFixed(2)}:1; at least ${ANNOUNCEMENT_MIN_CONTRAST}:1 is required.`;
    }
  }
  return null;
}
