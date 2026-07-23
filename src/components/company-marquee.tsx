'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';

/*
 * CompanyMarquee: auto-scrolling ticker of companies represented at
 * events run on ConferenceOS (real sponsor + speaker-company data — not
 * fabricated logos). Renders a real logo image where we have one
 * (sponsor-provided or a confidently-mapped domain — see
 * src/lib/company-logos.ts); falls back to the company name as text
 * when we don't, rather than risk showing the wrong company's logo.
 * CSS animation (.ata-ticker-track) drives the scroll, no client JS
 * needed for the motion itself — only the per-logo error fallback
 * requires 'use client'.
 */

export interface MarqueeCompany {
  name: string;
  logoUrl: string | null;
}

function MarqueeItem({ company }: { company: MarqueeCompany }) {
  const [errored, setErrored] = useState(false);

  if (company.logoUrl && !errored) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={company.logoUrl}
        alt={company.name}
        title={company.name}
        width={140}
        height={28}
        loading="lazy"
        decoding="async"
        className="h-6 w-auto max-w-[140px] object-contain opacity-70 brightness-0 invert transition-opacity duration-150 hover:opacity-100 sm:h-7"
        onError={() => setErrored(true)}
      />
    );
  }

  return (
    <span className="whitespace-nowrap text-lg font-bold text-white/55 sm:text-xl">
      {company.name}
    </span>
  );
}

export function CompanyMarquee({ companies }: { companies: MarqueeCompany[] }) {
  if (companies.length === 0) return null;

  // Duplicate the list so the CSS translateX(-50%) loop is seamless.
  const looped = [...companies, ...companies];

  return (
    <div className="overflow-hidden py-2" style={{ maskImage: 'linear-gradient(90deg, transparent, black 10%, black 90%, transparent)' }}>
      <div className="ata-ticker-track flex w-max items-center gap-10 sm:gap-16">
        {looped.map((company, i) => (
          <div key={`${company.name}-${i}`} className="flex shrink-0 items-center">
            <MarqueeItem company={company} />
          </div>
        ))}
      </div>
    </div>
  );
}
