/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * SpaceHeroBg: the default hero/footer background — the "A sky that keeps
 * drawing itself" animated night sky (NightSkyCanvas) under the readability
 * gradients. Drop inside any `relative` container; renders as
 * absolute-positioned layers filling that container.
 *
 * Replaced the earlier static space photo (/hero-space-bg*.webp) + CSS star
 * overlay in #705; the prop surface is kept compatible so call sites didn't
 * change. `shootingStarCount` and `preload` are retained for that
 * compatibility but are no-ops — the canvas draws no shooting stars, and
 * there is no longer an LCP hero image to preload (#400's concern).
 * Every animated instance uses NightSkyCanvas's shared accessible motion
 * control so homepage and event-hero consumers cannot omit it accidentally.
 */

import { NightSkyCanvas } from './night-sky-canvas';

interface SpaceHeroBgProps {
  seed?: number;
  starCount?: number;
  /** No-op since #705 — the canvas sky has no shooting stars. */
  shootingStarCount?: number;
  /** Sky opacity — footers/inner sections use a lower value than the primary hero */
  imageOpacity?: number;
  /** No-op since #705 — the canvas replaced the preloaded LCP hero image. */
  preload?: boolean;
}

export function SpaceHeroBg({
  seed = 42,
  starCount = 100,
  imageOpacity = 1,
}: SpaceHeroBgProps) {
  return (
    <>
      {/* Animated night sky */}
      <NightSkyCanvas
        seed={seed}
        starCount={starCount}
        opacity={imageOpacity}
        showMotionControl
        motionControlPosition="left"
      />

      {/* Gradient overlays for text readability and edge blending */}
      <div className="absolute inset-0 bg-gradient-to-b from-[#0B1426]/60 via-transparent to-[#0B1426]/90" />
      <div className="absolute inset-0 bg-gradient-to-r from-[#0B1426]/30 via-transparent to-[#0B1426]/30" />
      <div
        className="absolute inset-0"
        style={{
          background: 'radial-gradient(ellipse at center, transparent 40%, rgba(11,20,38,0.5) 100%)',
        }}
      />
    </>
  );
}
