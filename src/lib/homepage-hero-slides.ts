/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  normalizeSchemelessBareDomain,
  urlFieldError,
} from '@/lib/url-field-guard';

export const MAX_HERO_PHOTO_SLIDES = 8;

export interface HeroPhotoSlide {
  imageUrl: string;
  alt: string;
}

function ownValue(value: object, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(value, key)) return undefined;
  return Reflect.get(value, key);
}

function parseSlide(value: unknown): HeroPhotoSlide | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  try {
    const rawImageUrl = ownValue(value, 'imageUrl');
    const rawAlt = ownValue(value, 'alt');
    if (typeof rawImageUrl !== 'string' || typeof rawAlt !== 'string') {
      return null;
    }

    const imageUrl = rawImageUrl.trim();
    if (
      imageUrl.length === 0 ||
      urlFieldError(rawImageUrl, {
        allowSiteRelativePath: true,
        label: 'Hero slide image URL',
      })
    ) {
      return null;
    }

    return {
      imageUrl: normalizeSchemelessBareDomain(imageUrl),
      alt: rawAlt.trim(),
    };
  } catch {
    return null;
  }
}

export function parseHeroPhotoSlides(
  config: Record<string, unknown>,
): HeroPhotoSlide[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return [];

  try {
    const configured = ownValue(config, 'slides');
    if (!Array.isArray(configured)) return [];

    const slides: HeroPhotoSlide[] = [];
    const limit = Math.min(configured.length, MAX_HERO_PHOTO_SLIDES);
    for (let index = 0; index < limit; index += 1) {
      const parsed = parseSlide(Reflect.get(configured, String(index)));
      if (parsed) slides.push(parsed);
    }
    return slides;
  } catch {
    return [];
  }
}
