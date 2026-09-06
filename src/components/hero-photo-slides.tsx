/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import { useEffect, useId, useState } from 'react';
import {
  HeroMotionControl,
  useHeroReducedMotion,
} from '@/components/hero-background-media';
import type { HeroPhotoSlide } from '@/lib/homepage-hero-slides';

export const HERO_PHOTO_SLIDE_INTERVAL_MS = 6_000;

export function HeroPhotoSlides({
  slides,
  className = '',
  overlayClassName = 'bg-gradient-to-b from-black/40 via-black/10 to-black/60',
}: {
  slides: readonly HeroPhotoSlide[];
  className?: string;
  overlayClassName?: string;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [manuallyPaused, setManuallyPaused] = useState(false);
  const reducedMotion = useHeroReducedMotion();
  const slideshowId = useId();

  useEffect(() => {
    if (slides.length < 2 || reducedMotion || manuallyPaused) return undefined;
    const timer = window.setInterval(() => {
      setActiveIndex((current) => (current + 1) % slides.length);
    }, HERO_PHOTO_SLIDE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [manuallyPaused, reducedMotion, slides.length]);

  if (slides.length === 0) return null;

  const displayedIndex = activeIndex % slides.length;
  const mediaClass =
    `pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-1000 ease-in-out ${className}`.trim();

  return (
    <div className="absolute inset-0 overflow-hidden">
      <div id={slideshowId} className="absolute inset-0">
        {slides.map((slide, index) => {
          const active = index === displayedIndex;
          return (
            // Native img preserves the existing organizationImage URL contract,
            // including arbitrary hosted URLs and site-relative paths.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={`${slide.imageUrl}:${index}`}
              src={slide.imageUrl}
              alt={active ? slide.alt : ''}
              aria-hidden={active ? undefined : true}
              loading={index === 0 ? 'eager' : 'lazy'}
              className={`${mediaClass} ${active ? 'opacity-100' : 'opacity-0'}`}
            />
          );
        })}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 ${overlayClassName}`.trim()}
        />
      </div>
      {slides.length > 1 && !reducedMotion ? (
        <HeroMotionControl
          paused={manuallyPaused}
          controls={slideshowId}
          onToggle={() => setManuallyPaused((paused) => !paused)}
        />
      ) : null}
    </div>
  );
}
