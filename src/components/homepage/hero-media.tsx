/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import { HeroBackgroundMedia } from '@/components/hero-background-media';
import { HeroPhotoSlides } from '@/components/hero-photo-slides';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import { parseHeroPhotoSlides } from '@/lib/homepage-hero-slides';

/**
 * Scrim over hero photos/video (the only layer painted above the media — the
 * starfield's own gradients sit beneath it). Measured 2026-09-10: the old
 * 70/25/85 vertical gradient left the subhead at 2.02:1 on the brightest
 * slide; a +59% #0B1426 layer behind the text block was needed for 4.5:1.
 * This combines a radial darkening centred on the text (~0.6) with a
 * vertical base (0.7 → 0.55 → 0.9), ≈0.82 behind the copy.
 */
export const HERO_MEDIA_SCRIM =
  'bg-[radial-gradient(ellipse_65%_60%_at_50%_50%,rgba(11,20,38,0.6),rgba(11,20,38,0.3)_70%,rgba(11,20,38,0)),linear-gradient(to_bottom,rgba(11,20,38,0.7),rgba(11,20,38,0.55)_45%,rgba(11,20,38,0.9))]';

/**
 * True when the hero shows a still that fully covers the animated starfield:
 * photo slides (used whenever no background video is set), or a background
 * image or poster. A video-only hero keeps the starfield, because reduced
 * motion or a slow network can suppress the video and leave nothing behind it.
 */
export function heroHasStillMedia(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): boolean {
  const hasVideo = Boolean(ctx.heroBgVideoUrl?.trim());
  if (!hasVideo && parseHeroPhotoSlides(config).length > 0) return true;
  return Boolean(ctx.heroBgImageUrl?.trim() || ctx.heroBgPosterUrl?.trim());
}

/** HERO background layer: configured photo slides, else organization media. */
export function renderHeroMedia(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const slides = parseHeroPhotoSlides(config);
  if (slides.length > 0 && !ctx.heroBgVideoUrl?.trim()) {
    return (
      <HeroPhotoSlides
        slides={slides}
        overlayClassName={HERO_MEDIA_SCRIM}
      />
    );
  }

  if (!ctx.hasHeroBackgroundMedia) return null;
  return (
    <HeroBackgroundMedia
      imageUrl={ctx.heroBgImageUrl}
      videoUrl={ctx.heroBgVideoUrl}
      posterUrl={ctx.heroBgPosterUrl}
      overlayClassName={HERO_MEDIA_SCRIM}
    />
  );
}
