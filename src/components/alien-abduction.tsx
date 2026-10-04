/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * AlienAbduction: the illustrated flying-saucer scene for the branded 404
 * page — a saucer beaming up a business person, a developer, and a cow.
 * Ported from allthingsai.org's NotFound page (mrhinkle/allthingsai-org)
 * so events.allthingsai.org gets the same treatment as the parent site.
 * Pure CSS animation over a static raster asset — no JS state needed.
 */

export function AlienAbduction({ className = '' }: { className?: string }) {
  return (
    <div className={`relative inline-block ${className}`}>
      <style>{`
        @keyframes cos404Glow {
          0%, 100% { opacity: 0.35; transform: scale(1); }
          50% { opacity: 0.65; transform: scale(1.08); }
        }
        @keyframes cos404Beam {
          0% { transform: translateY(100%); opacity: 0; }
          10% { opacity: 0.7; }
          85% { opacity: 0.7; }
          100% { transform: translateY(-115%); opacity: 0; }
        }
        .cos404-glow { animation: cos404Glow 2.6s ease-in-out infinite; }
        .cos404-beam-clip { clip-path: polygon(34% 17%, 67% 17%, 97% 100%, 2% 100%); }
        .cos404-beam-band { animation: cos404Beam 2.4s linear infinite; }
        @media (prefers-reduced-motion: reduce) { .cos404-glow, .cos404-beam-band { animation: none; } }
      `}</style>
      <div
        className="cos404-glow absolute left-1/2 top-[10%] h-24 w-40 -translate-x-1/2 rounded-full pointer-events-none sm:h-28 sm:w-48"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(102,170,255,0.85) 0%, rgba(48,127,226,0.35) 45%, transparent 75%)',
          filter: 'blur(6px)',
        }}
        aria-hidden="true"
      />
      <img
        src="/alien-abduction.webp"
        alt="A flying saucer beaming up a business person, a developer, and a cow"
        className="relative h-64 w-auto select-none sm:h-72 md:h-80"
        draggable={false}
      />
      <div
        className="cos404-beam-clip absolute inset-0 overflow-hidden pointer-events-none"
        aria-hidden="true"
      >
        <div
          className="cos404-beam-band absolute left-0 right-0 h-16"
          style={{
            background:
              'linear-gradient(to top, transparent 0%, rgba(102,170,255,0.55) 45%, rgba(255,255,255,0.6) 50%, rgba(102,170,255,0.55) 55%, transparent 100%)',
            mixBlendMode: 'screen',
          }}
        />
      </div>
    </div>
  );
}
