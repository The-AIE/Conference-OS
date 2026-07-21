/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

export type ProspectusPdfTier = {
  name: string;
  priceCents: number;
  description?: string | null;
  maxSponsors?: number | null;
  soldCount?: number;
  benefits: { name: string; quantity?: number | null; description: string }[];
};

export type ProspectusPdfAddOn = {
  name: string;
  priceCents: number;
  description?: string | null;
  inventory: number;
  soldCount?: number;
};

export type ProspectusPdfInput = {
  eventName: string;
  brandColor?: string | null;
  supportEmail?: string | null;
  showAvailability: boolean;
  tiers: ProspectusPdfTier[];
  addOns: ProspectusPdfAddOn[];
  /** Ordered unique benefit names for the matrix rows. */
  benefitNames: string[];
  /** level name → benefit name → display cell (qty or "✓" or "—") */
  matrix: Record<string, Record<string, string>>;
};

const pdfText = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');

const dollars = (cents: number) =>
  (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });

// Body text renders in 10pt Helvetica at x=40 on a 612pt-wide page. ~92
// characters is a safe fit inside the ~532pt content column; longer strings
// (DB descriptions, wide matrix rows) must wrap or they run off the page and
// become visually clipped. Title/subtitle are short by construction.
export const PDF_MAX_LINE_CHARS = 92;

/**
 * Greedy word-wrap that keeps every emitted line within `maxChars`, preserving
 * the source line's leading indent (and aligning continuations under a "- "
 * bullet). Over-long single tokens (e.g. URLs) are hard-broken so nothing ever
 * exceeds the width.
 */
export function wrapLine(line: string, maxChars = PDF_MAX_LINE_CHARS): string[] {
  if (line.length <= maxChars) return [line];
  const leading = line.match(/^\s*/)?.[0] ?? '';
  const cont = /^\s*-\s/.test(line) ? `${leading}    ` : leading;
  const words = line.trimStart().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = leading;
  const isEmptyPrefix = (s: string) => s === leading || s === cont;

  for (let word of words) {
    // Hard-break a single word longer than the usable width.
    while (word.length > maxChars - cont.length) {
      const room = maxChars - (isEmptyPrefix(cur) ? cur.length : cur.length + 1);
      if (!isEmptyPrefix(cur) && room > 0) {
        cur += ` ${word.slice(0, room)}`;
        out.push(cur);
        word = word.slice(room);
      } else {
        if (!isEmptyPrefix(cur)) out.push(cur);
        out.push(cont + word.slice(0, maxChars - cont.length));
        word = word.slice(maxChars - cont.length);
      }
      cur = cont;
    }
    const candidate = isEmptyPrefix(cur) ? cur + word : `${cur} ${word}`;
    if (candidate.length > maxChars && !isEmptyPrefix(cur)) {
      out.push(cur);
      cur = cont + word;
    } else {
      cur = candidate;
    }
  }
  if (cur.trim().length > 0 || out.length === 0) out.push(cur);
  return out;
}

/**
 * Dependency-free multi-line prospectus PDF (same raw-bytes approach as
 * invoice-pdf.ts). Content may span multiple pages when the catalog is large.
 */
export function renderProspectusPdf(input: ProspectusPdfInput): Buffer {
  const lines: string[] = [
    input.eventName,
    'SPONSORSHIP PROSPECTUS',
    '',
    'Put your brand in front of the businesses building with AI — on stage, on the expo floor,',
    'in email mailings, and in your own virtual booth on the event site.',
    '',
  ];

  if (input.tiers.length === 0) {
    lines.push('The prospectus for this event is coming soon.');
  } else {
    lines.push('SPONSORSHIP LEVELS');
    lines.push('');
    for (const tier of input.tiers) {
      lines.push(`${tier.name} — ${dollars(tier.priceCents)}`);
      if (tier.description) lines.push(tier.description);
      if (input.showAvailability) {
        if (tier.maxSponsors != null) {
          const remaining = Math.max(0, tier.maxSponsors - (tier.soldCount ?? 0));
          lines.push(
            remaining <= 0
              ? 'Sold out'
              : `${remaining} of ${tier.maxSponsors} available`
          );
        } else {
          lines.push('Availability open');
        }
      }
      for (const b of tier.benefits) {
        const qty = b.quantity ? ` x ${b.quantity}` : '';
        lines.push(`  - ${b.name}${qty}: ${b.description}`);
      }
      lines.push('');
    }
  }

  if (input.benefitNames.length > 0 && input.tiers.length > 0) {
    lines.push('BENEFITS BY LEVEL');
    const header = ['Benefit', ...input.tiers.map((t) => t.name)].join(' | ');
    lines.push(header);
    for (const benefit of input.benefitNames) {
      const cells = input.tiers.map((t) => input.matrix[t.name]?.[benefit] ?? '—');
      lines.push([benefit, ...cells].join(' | '));
    }
    lines.push('');
  }

  if (input.addOns.length > 0) {
    lines.push('ADD-ON SPONSORSHIPS');
    lines.push('');
    for (const a of input.addOns) {
      lines.push(`${a.name} — ${dollars(a.priceCents)}`);
      if (a.description) lines.push(a.description);
      if (input.showAvailability) {
        const remaining = Math.max(0, a.inventory - (a.soldCount ?? 0));
        lines.push(
          remaining <= 0
            ? 'Sold out'
            : `${remaining} of ${a.inventory} available`
        );
      }
      lines.push('');
    }
  }

  if (input.supportEmail) {
    lines.push(`Contact: ${input.supportEmail}`);
  }

  const color = /^#[0-9a-f]{6}$/i.test(input.brandColor ?? '')
    ? [1, 3, 5].map((start) => parseInt(input.brandColor!.slice(start, start + 2), 16) / 255)
    : [0.12, 0.2, 0.45];

  // Width-wrap every line so long descriptions and wide matrix rows stay
  // inside the page instead of running off the right edge.
  const wrappedLines = lines.flatMap((line) => wrapLine(line));

  // Paginate: ~28 body lines per page under the header bar.
  const linesPerPage = 28;
  const pages: string[][] = [];
  for (let i = 0; i < wrappedLines.length; i += linesPerPage) {
    pages.push(wrappedLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push(['']);

  // Object layout: 1 Catalog, 2 Pages, then per page: Page, Content; then Font.
  // Page N uses objects 3+2*(N-1) (page) and 4+2*(N-1) (content).
  // Font is the last object.
  const pageCount = pages.length;
  const fontObjNum = 3 + pageCount * 2;
  const pageKids = pages
    .map((_, index) => `${3 + index * 2} 0 R`)
    .join(' ');

  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageKids}] /Count ${pageCount} >>`,
  ];

  for (let p = 0; p < pageCount; p++) {
    const pageObjNum = 3 + p * 2;
    const contentObjNum = pageObjNum + 1;
    const pageLines = pages[p];
    const commands =
      `${color.join(' ')} rg 0 778 612 14 re f\n` +
      pageLines
        .map((line, index) => {
          const isTitle = p === 0 && index === 0;
          const isSubtitle = p === 0 && index === 1;
          const size = isTitle ? 18 : isSubtitle ? 13 : 10;
          const y = 760 - index * 22;
          return `BT /F1 ${size} Tf 40 ${y} Td (${pdfText(line)}) Tj ET`;
        })
        .join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>`
    );
    objects.push(
      `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`
    );
  }

  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output, 'binary');
}

/** Build matrix cells from LEVEL tiers and their benefit items (by name). */
export function buildBenefitMatrix(
  tiers: {
    name: string;
    benefitItems: { name: string; quantity: number | null; description: string }[];
  }[]
): { benefitNames: string[]; matrix: Record<string, Record<string, string>> } {
  const benefitNames: string[] = [];
  const seen = new Set<string>();
  for (const tier of tiers) {
    for (const b of tier.benefitItems) {
      if (!seen.has(b.name)) {
        seen.add(b.name);
        benefitNames.push(b.name);
      }
    }
  }
  const matrix: Record<string, Record<string, string>> = {};
  for (const tier of tiers) {
    matrix[tier.name] = {};
    const byName = new Map(tier.benefitItems.map((b) => [b.name, b]));
    for (const name of benefitNames) {
      const b = byName.get(name);
      if (!b) {
        matrix[tier.name][name] = '—';
      } else if (b.quantity != null) {
        matrix[tier.name][name] = String(b.quantity);
      } else {
        matrix[tier.name][name] = '✓';
      }
    }
  }
  return { benefitNames, matrix };
}
