/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * CompanyMarquee: auto-scrolling ticker of companies represented at
 * events run on ConferenceOS (real sponsor + speaker-company data — not
 * fabricated logos). Pure CSS animation (.ata-ticker-track), no client JS.
 */

interface CompanyMarqueeProps {
  companies: string[];
}

export function CompanyMarquee({ companies }: CompanyMarqueeProps) {
  if (companies.length === 0) return null;

  // Duplicate the list so the CSS translateX(-50%) loop is seamless.
  const looped = [...companies, ...companies];

  return (
    <div className="overflow-hidden py-2" style={{ maskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)' }}>
      <div className="ata-ticker-track flex w-max items-center gap-10 sm:gap-16">
        {looped.map((name, i) => (
          <span
            key={`${name}-${i}`}
            className="whitespace-nowrap text-lg font-bold text-white/30 sm:text-xl"
          >
            {name}
          </span>
        ))}
      </div>
    </div>
  );
}
