/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

/*
 * SpaceBackground: Animated space-themed background layer, ported from
 * allthingsai.org's component of the same name (mrhinkle/allthingsai-org)
 * to match the conference site template's hero/footer treatment to the
 * parent brand.
 *
 * - Procedural twinkling star field with varied sizes (no images needed)
 * - Larger "accent" stars with prominent glow halos
 * - Occasional shooting stars with brand-colored trails
 * - Faint constellation connection lines for a tech/network feel
 * - Pure CSS animations, deterministic seeded placement (no layout shift
 *   on hydration), respects prefers-reduced-motion
 */

import { useMemo } from 'react';

const CSS_NUMBER_PRECISION = 5;

export function serializeSpaceNumber(value: number): string {
  return Number(value.toFixed(CSS_NUMBER_PRECISION)).toString();
}

function serializeSpaceDimension(value: number, unit: '%' | 'px' | 's'): string {
  return `${serializeSpaceNumber(value)}${unit}`;
}

function seededRandom(seed: number) {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

interface Star {
  id: number;
  x: number;
  y: number;
  size: number;
  opacity: number;
  delay: number;
  duration: number;
  tier: 'small' | 'medium' | 'large' | 'accent';
  color: string;
}

interface ConstellationLine {
  id: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity: number;
}

interface SpaceBackgroundProps {
  starCount?: number;
  shootingStarCount?: number;
  showConstellations?: boolean;
  seed?: number;
  className?: string;
}

export function SpaceBackground({
  starCount = 120,
  shootingStarCount = 3,
  showConstellations = true,
  seed = 42,
  className = '',
}: SpaceBackgroundProps) {
  const stars: Star[] = useMemo(() => {
    return Array.from({ length: starCount }, (_, i) => {
      const rand = seededRandom(seed + i * 11 + 2);

      let tier: Star['tier'];
      let size: number;
      if (rand > 0.95) {
        tier = 'accent';
        size = 3 + seededRandom(seed + i * 23 + 8) * 2;
      } else if (rand > 0.83) {
        tier = 'large';
        size = 2 + seededRandom(seed + i * 23 + 8) * 1.5;
      } else if (rand > 0.58) {
        tier = 'medium';
        size = 1.2 + seededRandom(seed + i * 23 + 8) * 1;
      } else {
        tier = 'small';
        size = 0.8 + seededRandom(seed + i * 23 + 8) * 0.6;
      }

      let color: string;
      if (i % 7 === 0) {
        color = '#66AAFF'; // brand blue accent
      } else if (i % 19 === 0) {
        color = '#F5922A'; // brand orange accent
      } else if (i % 4 === 0) {
        color = '#C8DFFF';
      } else {
        color = '#FFFFFF';
      }

      let opacity: number;
      switch (tier) {
        case 'accent':
          opacity = 0.8 + seededRandom(seed + i * 13 + 3) * 0.2;
          break;
        case 'large':
          opacity = 0.6 + seededRandom(seed + i * 13 + 3) * 0.3;
          break;
        case 'medium':
          opacity = 0.4 + seededRandom(seed + i * 13 + 3) * 0.4;
          break;
        default:
          opacity = 0.3 + seededRandom(seed + i * 13 + 3) * 0.5;
      }

      return {
        id: i,
        x: seededRandom(seed + i * 3) * 100,
        y: seededRandom(seed + i * 7 + 1) * 100,
        size,
        opacity,
        delay: seededRandom(seed + i * 17 + 4) * 6,
        duration: 2 + seededRandom(seed + i * 19 + 5) * 4,
        tier,
        color,
      };
    });
  }, [starCount, seed]);

  const constellationLines: ConstellationLine[] = useMemo(() => {
    if (!showConstellations) return [];
    const lines: ConstellationLine[] = [];
    const maxDist = 15;
    let lineId = 0;
    const constellationStars = stars.filter((_, i) => i % 4 === 0);

    for (let i = 0; i < constellationStars.length; i++) {
      for (let j = i + 1; j < constellationStars.length; j++) {
        const dx = constellationStars[i].x - constellationStars[j].x;
        const dy = constellationStars[i].y - constellationStars[j].y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < maxDist && lines.length < 30) {
          lines.push({
            id: lineId++,
            x1: constellationStars[i].x,
            y1: constellationStars[i].y,
            x2: constellationStars[j].x,
            y2: constellationStars[j].y,
            opacity: 0.06 + (1 - dist / maxDist) * 0.14,
          });
        }
      }
    }
    return lines;
  }, [stars, showConstellations]);

  const getGlowColor = (color: string, tier: Star['tier']) => {
    const intensity = tier === 'accent' ? 0.5 : 0.35;
    if (color === '#66AAFF') return `rgba(102,170,255,${intensity})`;
    if (color === '#F5922A') return `rgba(245,146,42,${intensity})`;
    if (color === '#C8DFFF') return `rgba(200,223,255,${intensity})`;
    return `rgba(255,255,255,${intensity})`;
  };

  return (
    <div
      className={`absolute inset-0 overflow-hidden pointer-events-none ${className}`}
      aria-hidden="true"
    >
      {constellationLines.length > 0 && (
        <svg
          className="absolute inset-0 w-full h-full"
          xmlns="http://www.w3.org/2000/svg"
          preserveAspectRatio="none"
        >
          {constellationLines.map((line) => (
            <line
              key={line.id}
              x1={serializeSpaceDimension(line.x1, '%')}
              y1={serializeSpaceDimension(line.y1, '%')}
              x2={serializeSpaceDimension(line.x2, '%')}
              y2={serializeSpaceDimension(line.y2, '%')}
              stroke="#66AAFF"
              strokeWidth="0.6"
              opacity={serializeSpaceNumber(line.opacity)}
            />
          ))}
        </svg>
      )}

      {stars.map((star) => (
        <div
          key={star.id}
          className="absolute rounded-full star-twinkle"
          style={{
            left: serializeSpaceDimension(star.x, '%'),
            top: serializeSpaceDimension(star.y, '%'),
            width: serializeSpaceDimension(star.size, 'px'),
            height: serializeSpaceDimension(star.size, 'px'),
            backgroundColor: star.color,
            opacity: serializeSpaceNumber(star.opacity),
            animationDelay: serializeSpaceDimension(star.delay, 's'),
            animationDuration: serializeSpaceDimension(star.duration, 's'),
            ...(star.tier === 'accent' || star.tier === 'large'
              ? {
                  boxShadow: `0 0 ${serializeSpaceDimension(star.size * 3, 'px')} ${serializeSpaceDimension(star.size * 1.2, 'px')} ${getGlowColor(star.color, star.tier)}`,
                }
              : star.tier === 'medium'
                ? {
                    boxShadow: `0 0 ${serializeSpaceDimension(star.size * 2, 'px')} ${serializeSpaceDimension(star.size * 0.5, 'px')} rgba(255,255,255,0.15)`,
                  }
                : {}),
          }}
        />
      ))}

      {Array.from({ length: shootingStarCount }, (_, i) => {
        const startX = 15 + seededRandom(seed + i * 100) * 65;
        const startY = seededRandom(seed + i * 100 + 50) * 35;
        const delay = 2 + seededRandom(seed + i * 100 + 99) * 14;
        const duration = 1.2 + seededRandom(seed + i * 100 + 77) * 1;

        return (
          <div
            key={`shooting-${i}`}
            className="ata-shooting-star"
            style={{
              left: serializeSpaceDimension(startX, '%'),
              top: serializeSpaceDimension(startY, '%'),
              animationDelay: serializeSpaceDimension(delay, 's'),
              animationDuration: serializeSpaceDimension(duration, 's'),
            }}
          />
        );
      })}
    </div>
  );
}
