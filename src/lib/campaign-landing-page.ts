/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Fixed capped campaign-landing anatomy (#979). Every section is optional;
 * the public renderer emits only populated sections — never placeholders.
 */

export const CAMPAIGN_LANDING_SECTION_KEYS = [
  'hero',
  'proofStrip',
  'valueProp',
  'faq',
  'ctaBand',
] as const;

export type CampaignLandingSectionKey =
  (typeof CAMPAIGN_LANDING_SECTION_KEYS)[number];

export const CAMPAIGN_LANDING_SECTION_LABELS: Record<
  CampaignLandingSectionKey,
  string
> = {
  hero: 'Hero',
  proofStrip: 'Proof strip',
  valueProp: 'Value prop',
  faq: 'FAQ',
  ctaBand: 'CTA band',
};

const TEXT_MAX = 500;
const BODY_MAX = 4_000;
const SLUG_MAX = 80;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type CampaignHeroSection = {
  headline?: string;
  subhead?: string;
  ctaLabel?: string;
};

export type CampaignProofItem = {
  label: string;
  value?: string;
};

export type CampaignProofStripSection = {
  items?: CampaignProofItem[];
};

export type CampaignValuePropSection = {
  headline?: string;
  body?: string;
};

export type CampaignFaqItem = {
  question: string;
  answer: string;
};

export type CampaignFaqSection = {
  items?: CampaignFaqItem[];
};

export type CampaignCtaBandSection = {
  headline?: string;
  body?: string;
  ctaLabel?: string;
};

export type CampaignLandingSections = {
  hero?: CampaignHeroSection;
  proofStrip?: CampaignProofStripSection;
  valueProp?: CampaignValuePropSection;
  faq?: CampaignFaqSection;
  ctaBand?: CampaignCtaBandSection;
};

function cleanText(value: unknown, max = TEXT_MAX): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = Array.from(value.replace(/[\u0000-\u001f\u007f]/g, '').trim())
    .slice(0, max)
    .join('');
  return cleaned || undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseHero(raw: unknown): CampaignHeroSection | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const headline = cleanText(rec.headline);
  const subhead = cleanText(rec.subhead);
  const ctaLabel = cleanText(rec.ctaLabel, 80);
  if (!headline && !subhead && !ctaLabel) return undefined;
  return { headline, subhead, ctaLabel };
}

function parseProofStrip(raw: unknown): CampaignProofStripSection | undefined {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.items)) return undefined;
  const items: CampaignProofItem[] = [];
  for (const item of rec.items) {
    const row = asRecord(item);
    const label = cleanText(row?.label, 120);
    if (!label) continue;
    const value = cleanText(row?.value, 120);
    items.push(value ? { label, value } : { label });
  }
  if (items.length === 0) return undefined;
  return { items };
}

function parseValueProp(raw: unknown): CampaignValuePropSection | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const headline = cleanText(rec.headline);
  const body = cleanText(rec.body, BODY_MAX);
  if (!headline && !body) return undefined;
  return { headline, body };
}

function parseFaq(raw: unknown): CampaignFaqSection | undefined {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.items)) return undefined;
  const items: CampaignFaqItem[] = [];
  for (const item of rec.items) {
    const row = asRecord(item);
    const question = cleanText(row?.question);
    const answer = cleanText(row?.answer, BODY_MAX);
    if (!question || !answer) continue;
    items.push({ question, answer });
  }
  if (items.length === 0) return undefined;
  return { items };
}

function parseCtaBand(raw: unknown): CampaignCtaBandSection | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const headline = cleanText(rec.headline);
  const body = cleanText(rec.body, BODY_MAX);
  const ctaLabel = cleanText(rec.ctaLabel, 80);
  if (!headline && !body && !ctaLabel) return undefined;
  return { headline, body, ctaLabel };
}

/** Defensive parse: unknown/invalid JSON becomes `{}` (no sections). */
export function parseCampaignLandingSections(
  raw: unknown,
): CampaignLandingSections {
  const rec = asRecord(raw) ?? {};
  return {
    hero: parseHero(rec.hero),
    proofStrip: parseProofStrip(rec.proofStrip),
    valueProp: parseValueProp(rec.valueProp),
    faq: parseFaq(rec.faq),
    ctaBand: parseCtaBand(rec.ctaBand),
  };
}

export function isCampaignSectionPopulated(
  sections: CampaignLandingSections,
  key: CampaignLandingSectionKey,
): boolean {
  switch (key) {
    case 'hero':
      return Boolean(sections.hero);
    case 'proofStrip':
      return Boolean(sections.proofStrip);
    case 'valueProp':
      return Boolean(sections.valueProp);
    case 'faq':
      return Boolean(sections.faq);
    case 'ctaBand':
      return Boolean(sections.ctaBand);
  }
}

export function populatedCampaignSectionKeys(
  sections: CampaignLandingSections,
): CampaignLandingSectionKey[] {
  return CAMPAIGN_LANDING_SECTION_KEYS.filter((key) =>
    isCampaignSectionPopulated(sections, key),
  );
}

export function normalizeCampaignSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, SLUG_MAX);
  return SLUG_RE.test(slug) ? slug : null;
}

export type SearchParamBag =
  | URLSearchParams
  | Record<string, string | string[] | undefined>;

function appendParam(
  search: URLSearchParams,
  key: string,
  value: string | string[] | undefined,
) {
  if (value == null) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item != null && item !== '') search.append(key, item);
    }
    return;
  }
  if (value !== '') search.set(key, value);
}

/** Copy the current request params onto `/events/{slug}/register` unchanged. */
export function buildCampaignRegisterHref(
  eventSlug: string,
  params?: SearchParamBag | null,
): string {
  const search = new URLSearchParams();
  if (params instanceof URLSearchParams) {
    for (const [key, value] of params.entries()) {
      search.append(key, value);
    }
  } else if (params) {
    for (const [key, value] of Object.entries(params)) {
      appendParam(search, key, value);
    }
  }
  const qs = search.toString();
  return `/events/${eventSlug}/register${qs ? `?${qs}` : ''}`;
}

export function campaignLandingPublicPath(
  eventSlug: string,
  pageSlug: string,
): string {
  return `/events/${eventSlug}/c/${pageSlug}`;
}

export function pathMatchesCampaignPage(
  path: string | null | undefined,
  eventSlug: string,
  pageSlug: string,
): boolean {
  if (!path) return false;
  const expected = campaignLandingPublicPath(eventSlug, pageSlug);
  const bare = path.split('?')[0] ?? path;
  return bare === expected || bare.endsWith(`/c/${pageSlug}`);
}
