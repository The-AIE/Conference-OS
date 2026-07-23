/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * SpaceHeroBg: the layered space-image + gradient + animated-star
 * background used behind allthingsai.org's HeroSection/PageHero/Footer.
 * Drop inside any `relative` container; renders as absolute-positioned
 * layers filling that container. Not a client component itself, but
 * pulls in SpaceBackground (which is).
 */

import { SpaceBackground } from './space-background';

interface SpaceHeroBgProps {
  seed?: number;
  starCount?: number;
  shootingStarCount?: number;
  /** Image opacity — footers/inner sections use a lower value than the primary hero */
  imageOpacity?: number;
  /**
   * Emit LCP hero preloads. Only the primary above-the-fold hero should set
   * this true — secondary SpaceHeroBg instances (footer, nested sections)
   * must not compete with LCP (#400).
   */
  preload?: boolean;
}

export function SpaceHeroBg({
  seed = 42,
  starCount = 100,
  shootingStarCount = 3,
  imageOpacity = 0.6,
  preload = false,
}: SpaceHeroBgProps) {
  return (
    <>
      {preload ? (
        <>
          <link
            rel="preload"
            as="image"
            href="/hero-space-bg-mobile.webp"
            type="image/webp"
            media="(max-width: 768px)"
            fetchPriority="high"
          />
          <link
            rel="preload"
            as="image"
            href="/hero-space-bg.webp"
            type="image/webp"
            media="(min-width: 769px)"
            fetchPriority="high"
          />
        </>
      ) : null}
      {/* Space background image */}
      <picture className="absolute inset-0 w-full h-full">
        <source type="image/webp" media="(max-width: 768px)" srcSet="/hero-space-bg-mobile.webp" />
        <source type="image/webp" srcSet="/hero-space-bg.webp" />
        <img
          src="/hero-space-bg-opt.webp"
          alt=""
          aria-hidden="true"
          width={1920}
          height={1072}
          fetchPriority={preload ? 'high' : 'auto'}
          decoding={preload ? 'sync' : 'async'}
          loading={preload ? 'eager' : 'lazy'}
          className="absolute inset-0 w-full h-full object-cover"
          style={{ opacity: imageOpacity }}
        />
      </picture>

      {/* Animated star overlay */}
      <SpaceBackground starCount={starCount} shootingStarCount={shootingStarCount} showConstellations seed={seed} />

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
