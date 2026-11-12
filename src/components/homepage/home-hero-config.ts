/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * HOME_HERO config (#1983): the site root's hero, about the organization
 * rather than one event. Pure parser, shared by the renderer and the config-schema
 * registry. Every string is trimmed, unknown keys are dropped, malformed
 * optional fields are ignored, and a missing headline fails closed.
 */

import {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';

export const HOME_HERO_ACCEPTED_SHAPE =
  '{ eyebrow?: string; headline: string; subhead?: string; primaryCta?: { label: string; href: safe-https-url-or-site-path }; secondaryCta?: { label: string; href: safe-https-url-or-site-path }; media?: { videoUrl?: safe-https-url-or-site-path; posterUrl?: safe-https-url-or-site-path; alt?: string }; showNextEvent?: boolean (default true) }';

export interface HomeHeroCta {
  label: string;
  /** A same-site path (`/events`) or a public https URL. */
  href: string;
}

export interface HomeHeroMedia {
  videoUrl: string | null;
  posterUrl: string | null;
  alt: string | null;
}

export interface HomeHeroConfig {
  eyebrow: string | null;
  headline: string;
  subhead: string | null;
  primaryCta: HomeHeroCta | null;
  secondaryCta: HomeHeroCta | null;
  media: HomeHeroMedia | null;
  showNextEvent: boolean;
}

const MISSING = Symbol('missing-home-hero-property');
const UNSAFE_HREF_CHARACTER =
  /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\\]/u;

function isPlainRecord(value: unknown): value is Record<PropertyKey, unknown> {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
  } catch {
    return false;
  }
}

/** Read only own data properties; organizer-supplied accessors never run. */
function ownValue(value: unknown, key: string): unknown {
  if (!isPlainRecord(value)) return MISSING;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value')
      ? descriptor.value
      : MISSING;
  } catch {
    return MISSING;
  }
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The PLACE `graphic.src` rule with the COMMITMENT `cta.href` same-origin
 * check: a site path that cannot change authority, or a public https URL
 * (the shared validator's `image` kind is the https-only mode). `javascript:`,
 * `http:`, protocol-relative, credentialed, and private-host URLs all fail.
 */
function safeHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > DEFAULT_HTTP_URL_MAX_LENGTH) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || UNSAFE_HREF_CHARACTER.test(trimmed)) return null;

  try {
    if (trimmed.startsWith('/')) {
      if (trimmed.startsWith('//')) return null;
      const base = new URL('https://conferenceos.invalid');
      const resolved = new URL(trimmed, base);
      // `/%2e//host` normalizes to the pathname `//host`, which a hard
      // navigation fallback would treat as protocol-relative.
      if (resolved.origin !== base.origin || resolved.pathname.startsWith('//')) {
        return null;
      }
      return trimmed;
    }
    return normalizeOptionalHttpUrl(trimmed, {
      label: 'Link',
      maxLength: DEFAULT_HTTP_URL_MAX_LENGTH,
      kind: 'image',
    });
  } catch {
    return null;
  }
}

function parseCta(value: unknown): HomeHeroCta | null {
  const label = nonEmptyString(ownValue(value, 'label'));
  const href = safeHref(ownValue(value, 'href'));
  return label && href ? { label, href } : null;
}

function parseMedia(value: unknown): HomeHeroMedia | null {
  const videoUrl = safeHref(ownValue(value, 'videoUrl'));
  const posterUrl = safeHref(ownValue(value, 'posterUrl'));
  if (!videoUrl && !posterUrl) return null;
  return { videoUrl, posterUrl, alt: nonEmptyString(ownValue(value, 'alt')) };
}

/** A hero without a headline is not renderable, so it fails closed. */
export function parseHomeHeroConfig(config: unknown): HomeHeroConfig | null {
  try {
    const headline = nonEmptyString(ownValue(config, 'headline'));
    if (!headline) return null;
    return {
      eyebrow: nonEmptyString(ownValue(config, 'eyebrow')),
      headline,
      subhead: nonEmptyString(ownValue(config, 'subhead')),
      primaryCta: parseCta(ownValue(config, 'primaryCta')),
      secondaryCta: parseCta(ownValue(config, 'secondaryCta')),
      media: parseMedia(ownValue(config, 'media')),
      showNextEvent: ownValue(config, 'showNextEvent') !== false,
    };
  } catch {
    return null;
  }
}

/**
 * Whether a HOME_HERO with this config shows the featured event through its
 * next-event strip. False for a config the renderer rejects or one that turns
 * the strip off, so NEXT_UP only steps aside for a hero that shows the event.
 */
export function homeHeroShowsFeaturedEvent(config: unknown): boolean {
  return parseHomeHeroConfig(config)?.showNextEvent === true;
}
