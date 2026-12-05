/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Fill a positioned container with NightSkyCanvas and readability gradients, always including its
 * shared accessible motion control. Retain shootingStarCount and preload as compatibility no-ops
 * because the canvas has neither shooting stars nor a hero image to preload.
 */

import { NightSkyCanvas } from './night-sky-canvas';

interface SpaceHeroBgProps {
  seed?: number;
  starCount?: number;
  /** Retain this compatibility prop as a no-op because the canvas does not draw shooting stars. */
  shootingStarCount?: number;
  /** Sky opacity — footers/inner sections use a lower value than the primary hero */
  imageOpacity?: number;
  /** Retain this compatibility prop as a no-op because the canvas has no LCP image to preload. */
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
