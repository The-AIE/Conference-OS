'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * NightSkyCanvas: the "A sky that keeps drawing itself" hero background —
 * a Canvas 2D night sky with a drifting light-blue nebula, a twinkling
 * star field, and constellations that trace themselves star-to-star with
 * a glowing dot, then settle and dim while the next one draws.
 *
 * Ported from Mark's approved artifact prototype (#705). Vanilla Canvas 2D,
 * no dependencies. Fills its nearest `relative` ancestor. Star placement is
 * seeded so a given `seed` renders the same sky every visit. The animation
 * loop only runs while the canvas is on screen, and prefers-reduced-motion
 * gets a single static frame instead of a loop.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';

// Palette from the approved prototype (kept as literals so the canvas needs
// no runtime CSS-variable reads): bg #050710, deep-indigo gas 28,63,102,
// sky-blue gas 125,211,252, violet whisper 167,139,250, star ink 234,244,255.
const BG = '#050710';

export interface NightSkyCanvasProps {
  /** Deterministic star/constellation layout — same seed, same sky. */
  seed?: number;
  /**
   * Density hint relative to the default field (100 = full density).
   * Secondary instances (footers) pass lower values for a quieter sky.
   */
  starCount?: number;
  /** Canvas opacity — lets secondary sections run the sky dimmed. */
  opacity?: number;
  /** Show the persistent manual motion control for an explicitly opted-in band. */
  showMotionControl?: boolean;
  /** Keep simultaneous motion controls on distinct edges. */
  motionControlPosition?: 'left' | 'right';
}

export interface AmbientNightSkyProps
  extends Omit<NightSkyCanvasProps, 'showMotionControl'> {
  /** Registry-driven sections opt in explicitly; omission keeps the band static. */
  enabled?: boolean;
}

interface NightSkyMotionController {
  setManuallyPaused(paused: boolean): void;
}

function mulberry32(seed: number) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function NightSkyCanvas({
  seed = 42,
  starCount = 100,
  opacity = 1,
  showMotionControl = false,
  motionControlPosition = 'right',
}: NightSkyCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<NightSkyMotionController | null>(null);
  const manuallyPausedRef = useRef(false);
  const [manuallyPaused, setManuallyPaused] = useState(false);
  const canvasId = useId();

  const togglePaused = useCallback(() => {
    const next = !manuallyPausedRef.current;
    manuallyPausedRef.current = next;
    setManuallyPaused(next);
    controllerRef.current?.setManuallyPaused(next);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const host = canvas.parentElement;
    const ctx = canvas.getContext('2d');
    if (!host || !ctx) return;

    const motionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = motionQuery?.matches ?? false;
    let manuallyPausedInLoop = manuallyPausedRef.current;
    let disposed = false;

    let W = 0;
    let H = 0;
    let rng = mulberry32(seed);

    const rand = (min: number, max: number) => min + rng() * (max - min);
    const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));
    const dist = (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

    interface Star {
      x: number;
      y: number;
      r: number;
      baseAlpha: number;
      twSpeed: number;
      twPhase: number;
      bright: boolean;
    }
    interface Blob {
      canvas: HTMLCanvasElement;
      size: number;
      baseX: number;
      baseY: number;
      amp: number;
      speed: number;
      phase: number;
      alpha: number;
      blend: GlobalCompositeOperation;
    }
    interface Constellation {
      path: number[];
    }

    let stars: Star[] = [];
    let constellations: Constellation[] = [];
    let settledPaths: number[][] = [];
    let activeIdx = 0;
    let segIdx = 0;
    let segT = 0;
    let pausing = false;
    let pauseTimer = 0;
    let lastTime = 0;
    let rafId = 0;
    let visible = false;

    // -- nebula: pre-render soft blurred blobs once, then cheaply blit + drift
    function makeBlobCanvas(size: number, rgb: string, coreAlpha: number) {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const bctx = c.getContext('2d');
      if (!bctx) return c;
      bctx.filter = `blur(${Math.round(size * 0.16)}px)`;
      const grad = bctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.28);
      grad.addColorStop(0, `rgba(${rgb},${coreAlpha})`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      bctx.fillStyle = grad;
      bctx.beginPath();
      bctx.arc(size / 2, size / 2, size * 0.28, 0, Math.PI * 2);
      bctx.fill();
      return c;
    }

    const nebulaBlobs: Blob[] = [
      { canvas: makeBlobCanvas(900, '28,63,102', 0.55), size: 900, baseX: 0.3, baseY: 0.55, amp: 46, speed: 0.05, phase: 0.4, alpha: 0.55, blend: 'source-over' },
      { canvas: makeBlobCanvas(760, '28,63,102', 0.5), size: 760, baseX: 0.72, baseY: 0.35, amp: 38, speed: 0.045, phase: 2.1, alpha: 0.45, blend: 'source-over' },
      { canvas: makeBlobCanvas(820, '125,211,252', 0.4), size: 820, baseX: 0.62, baseY: 0.62, amp: 52, speed: 0.06, phase: 1.1, alpha: 0.32, blend: 'lighter' },
      { canvas: makeBlobCanvas(680, '125,211,252', 0.4), size: 680, baseX: 0.22, baseY: 0.28, amp: 40, speed: 0.07, phase: 3.4, alpha: 0.26, blend: 'lighter' },
      { canvas: makeBlobCanvas(520, '167,139,250', 0.35), size: 520, baseX: 0.5, baseY: 0.45, amp: 30, speed: 0.04, phase: 5.0, alpha: 0.14, blend: 'lighter' },
    ];

    function drawNebula(t: number) {
      if (!ctx) return;
      for (const b of nebulaBlobs) {
        const x = b.baseX * W + Math.sin(t * b.speed + b.phase) * b.amp;
        const y = b.baseY * H + Math.cos(t * b.speed * 0.8 + b.phase) * b.amp * 0.6;
        ctx.globalAlpha = b.alpha;
        ctx.globalCompositeOperation = b.blend;
        ctx.drawImage(b.canvas, x - b.size / 2, y - b.size / 2, b.size, b.size);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    function buildStars() {
      const density = Math.min(Math.max(starCount / 100, 0.2), 1.5);
      const count = Math.max(40, Math.round(((W * H) / 9000) * density));
      stars = [];
      for (let i = 0; i < count; i++) {
        stars.push({
          x: rng(),
          y: rng(),
          r: rand(0.5, 1.7),
          baseAlpha: rand(0.35, 0.95),
          twSpeed: rand(0.6, 1.8),
          twPhase: rand(0, Math.PI * 2),
          bright: rng() < 0.12,
        });
      }
    }

    function drawStars(t: number) {
      if (!ctx) return;
      for (const s of stars) {
        const a = s.baseAlpha * (0.55 + 0.45 * Math.sin(t * s.twSpeed + s.twPhase));
        ctx.beginPath();
        if (s.bright) {
          ctx.shadowBlur = 6;
          ctx.shadowColor = `rgba(234,244,255,${a * 0.8})`;
        } else {
          ctx.shadowBlur = 0;
        }
        ctx.fillStyle = `rgba(234,244,255,${a})`;
        ctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }

    function nearestNeighborChain(indices: number[]) {
      const remaining = indices.slice();
      const path = [remaining.shift() as number];
      while (remaining.length) {
        const last = stars[path[path.length - 1]];
        let bestI = 0;
        let bestD = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const s = stars[remaining[i]];
          const d = dist(last.x * W, last.y * H, s.x * W, s.y * H);
          if (d < bestD) {
            bestD = d;
            bestI = i;
          }
        }
        path.push(remaining[bestI]);
        remaining.splice(bestI, 1);
      }
      return path;
    }

    function buildConstellations(): Constellation[] {
      const count = 6;
      const cols = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / cols);
      const cellW = W / cols;
      const cellH = H / rows;
      let idx = 0;
      const result: Constellation[] = [];

      for (let r = 0; r < rows && idx < count; r++) {
        for (let c = 0; c < cols && idx < count; c++) {
          const cx = c * cellW + cellW * 0.5 + rand(-cellW * 0.12, cellW * 0.12);
          const cy = r * cellH + cellH * 0.5 + rand(-cellH * 0.12, cellH * 0.12);
          const candidates: Array<{ i: number; d: number }> = [];
          for (let i = 0; i < stars.length; i++) {
            const s = stars[i];
            const d = dist(s.x * W, s.y * H, cx, cy);
            if (d < Math.min(cellW, cellH) * 0.55) candidates.push({ i, d });
          }
          candidates.sort((a, b) => a.d - b.d);
          const take = candidates.slice(0, randInt(5, 8)).map((o) => o.i);
          if (take.length >= 3) {
            result.push({ path: nearestNeighborChain(take) });
            idx++;
          }
        }
      }
      if (result.length === 0 && stars.length >= 2) {
        result.push({ path: [0, 1] });
      }
      return result;
    }

    function resetCycle() {
      constellations = buildConstellations();
      settledPaths = [];
      activeIdx = 0;
      segIdx = 0;
      segT = 0;
      pausing = false;
      pauseTimer = 0;
    }

    function pathPoints(path: number[]) {
      return path.map((i) => [stars[i].x * W, stars[i].y * H] as [number, number]);
    }

    function strokePath(pts: Array<[number, number]>, upTo: number, color: string, width: number, glow: boolean) {
      if (!ctx || pts.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i <= upTo && i < pts.length; i++) {
        ctx.lineTo(pts[i][0], pts[i][1]);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (glow) {
        ctx.shadowBlur = 8;
        ctx.shadowColor = color;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    function drawConstellations(dt: number) {
      if (!ctx) return;
      for (const settled of settledPaths) {
        strokePath(pathPoints(settled), settled.length - 1, 'rgba(125,211,252,0.22)', 1, false);
      }

      if (!constellations.length) return;
      const con = constellations[activeIdx];
      const pts = pathPoints(con.path);
      let dotX = pts[0] ? pts[0][0] : 0;
      let dotY = pts[0] ? pts[0][1] : 0;

      if (pausing) {
        strokePath(pts, pts.length - 1, 'rgba(191,232,255,0.55)', 1.3, true);
        pauseTimer -= dt;
        if (pauseTimer <= 0) {
          settledPaths.push(con.path);
          if (settledPaths.length >= constellations.length) {
            resetCycle();
          } else {
            activeIdx = (activeIdx + 1) % constellations.length;
            segIdx = 0;
            segT = 0;
          }
          pausing = false;
        }
        dotX = pts[pts.length - 1][0];
        dotY = pts[pts.length - 1][1];
      } else if (pts.length >= 2) {
        strokePath(pts, segIdx, 'rgba(191,232,255,0.5)', 1.3, true);

        const a = pts[segIdx];
        const b = pts[segIdx + 1];
        const segLen = Math.max(dist(a[0], a[1], b[0], b[1]), 1);
        const speed = 108; // px/sec tracing speed
        segT += (speed * dt) / segLen;
        if (segT >= 1) {
          segT = 0;
          segIdx++;
          if (segIdx >= pts.length - 1) {
            pausing = true;
            pauseTimer = 0.9;
          }
        }
        const t2 = Math.min(segT, 1);
        dotX = lerp(a[0], b[0], t2);
        dotY = lerp(a[1], b[1], t2);

        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(dotX, dotY);
        ctx.strokeStyle = 'rgba(191,232,255,0.75)';
        ctx.lineWidth = 1.3;
        ctx.shadowBlur = 8;
        ctx.shadowColor = 'rgba(191,232,255,0.9)';
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      const halo = ctx.createRadialGradient(dotX, dotY, 0, dotX, dotY, 14);
      halo.addColorStop(0, 'rgba(234,244,255,0.9)');
      halo.addColorStop(1, 'rgba(234,244,255,0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(dotX, dotY, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';

      ctx.beginPath();
      ctx.fillStyle = '#eaf4ff';
      ctx.arc(dotX, dotY, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    function drawVignette() {
      if (!ctx) return;
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.72);
      g.addColorStop(0, 'rgba(5,7,16,0)');
      g.addColorStop(1, 'rgba(5,7,16,0.6)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    function drawBase(t: number) {
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, W, H);
      drawNebula(t);
      drawStars(t);
    }

    function frame(now: number) {
      // A RAF handle is one-shot. Clear it before drawing so start() can never
      // mistake an already-fired handle for pending work.
      rafId = 0;
      if (disposed || !visible || reducedMotion || manuallyPausedInLoop) return;

      const t = now / 1000;
      const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 0;
      lastTime = now;

      drawBase(t);
      drawConstellations(dt);
      drawVignette();

      if (!disposed && visible && !reducedMotion && !manuallyPausedInLoop) {
        rafId = requestAnimationFrame(frame);
      }
    }

    function drawStaticFrame() {
      drawBase(0);
      for (const con of constellations) {
        strokePath(pathPoints(con.path), con.path.length - 1, 'rgba(125,211,252,0.22)', 1, false);
      }
      drawVignette();
    }

    function start() {
      if (disposed || !visible || reducedMotion || manuallyPausedInLoop || rafId) return;
      lastTime = 0;
      rafId = requestAnimationFrame(frame);
    }

    function stop() {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = host!.clientWidth;
      H = host!.clientHeight;
      if (W === 0 || H === 0) return;
      canvas!.width = W * dpr;
      canvas!.height = H * dpr;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Rebuild from the seed so a resize re-lays the same deterministic sky.
      rng = mulberry32(seed);
      buildStars();
      resetCycle();

      if (reducedMotion || manuallyPausedInLoop || !visible) drawStaticFrame();
    }

    let resizeTimer = 0;
    const resizeObserver = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(resize, 200);
    });
    resizeObserver.observe(host);

    // Only animate while on screen — footer instances shouldn't burn CPU
    // while the visitor reads the top of the page.
    const io = new IntersectionObserver((entries) => {
      if (disposed) return;
      visible = entries[0]?.isIntersecting ?? false;
      if (visible) start();
      else stop();
    });
    io.observe(canvas);

    const handleMotionPreference = (event: MediaQueryListEvent) => {
      if (disposed) return;
      reducedMotion = event.matches;
      if (reducedMotion) stop();
      else start();
    };
    motionQuery?.addEventListener('change', handleMotionPreference);

    const controller: NightSkyMotionController = {
      setManuallyPaused(next) {
        if (disposed) return;
        manuallyPausedInLoop = next;
        if (manuallyPausedInLoop) stop();
        else start();
      },
    };
    controllerRef.current = controller;

    resize();

    return () => {
      disposed = true;
      stop();
      window.clearTimeout(resizeTimer);
      motionQuery?.removeEventListener('change', handleMotionPreference);
      resizeObserver.disconnect();
      io.disconnect();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [seed, starCount]);

  return (
    <>
      <canvas
        id={canvasId}
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
        style={opacity < 1 ? { opacity } : undefined}
      />
      {showMotionControl ? (
        <button
          type="button"
          onClick={togglePaused}
          aria-controls={canvasId}
          aria-pressed={manuallyPaused}
          className={`absolute bottom-4 ${motionControlPosition === 'left' ? 'left-4' : 'right-4'} z-20 inline-flex min-h-11 items-center justify-center rounded-full border border-white/20 bg-space-900/80 px-4 text-xs font-medium text-white shadow-sm backdrop-blur-sm transition-colors hover:bg-space-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white`}
        >
          {manuallyPaused ? 'Resume animation' : 'Pause animation'}
        </button>
      ) : null}
    </>
  );
}

/**
 * Registry-driven bands opt in to the shared ambient layer explicitly.
 * SpaceHeroBg enables this same control for every animated hero background;
 * an omitted or false `enabled` value still renders no ambient layer at all.
 */
export function AmbientNightSky({ enabled = false, ...props }: AmbientNightSkyProps) {
  return enabled ? <NightSkyCanvas {...props} showMotionControl /> : null;
}
