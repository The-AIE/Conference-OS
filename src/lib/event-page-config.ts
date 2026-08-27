/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure config resolver for the public event landing page (#318 / #1213).
 *
 * Merges EventPageConfig over a polished default template. Unconfigured or
 * partially-configured events always fall back per field so the page never
 * renders broken/empty. Sections with no backing data are omitted.
 *
 * Section order + visibility: EventPageSection rows (#1213) are canonical when
 * present; EventPageConfig.sections JSON is the legacy fallback; type-aware
 * defaults apply when neither is set. Unknown section keys are ignored.
 */

import { getReadableTextColor, isValidHex } from '@/lib/theme';
import { resolveCanonicalAccent } from '@/lib/visual-templates';
import { escapeHtml } from '@/lib/safe-html';
import { getDefaultSectionEntriesForEventType } from '@/lib/event-type';

/** Default section order when EventPageConfig.sections is null (conference). */
export const DEFAULT_SECTION_ORDER = [
  'hero',
  'about',
  'schedule',
  'speakers',
  'sponsors',
  'tickets',
  'cfp',
  'scholarships',
  'tracks',
  'sizzle',
  'keynotes',
  'reviews',
  'recap',
  'travel',
] as const;

export type EventPageSectionKey = (typeof DEFAULT_SECTION_ORDER)[number];

export const EVENT_PAGE_SECTION_KEYS: readonly EventPageSectionKey[] =
  DEFAULT_SECTION_ORDER;

export const EVENT_PAGE_SECTION_LABELS: Record<EventPageSectionKey, string> = {
  hero: 'Hero',
  about: 'About',
  schedule: 'Schedule / featured sessions',
  speakers: 'Featured speakers',
  sponsors: 'Sponsors',
  tickets: 'Tickets / registration',
  cfp: 'Call for proposals',
  scholarships: 'Scholarships',
  tracks: 'Tracks',
  sizzle: 'Sizzle reel',
  keynotes: 'Featured keynotes',
  reviews: 'Reviews / testimonials',
  recap: 'Event recap',
  travel: 'Hotel & travel',
};

export type SectionConfigEntry = {
  key: EventPageSectionKey;
  visible: boolean;
};

/**
 * DB row shape for EventPageSection (#1213). Kept structural (not Prisma-
 * imported) so pure unit tests and edge runtimes can use it without the client.
 */
export type EventPageSectionRow = {
  sectionKey: string;
  position: number;
  isVisible: boolean;
};

/** Subset of EventPageConfig fields used by the resolver (null = unconfigured). */
export type EventPageConfigFields = {
  sections?: unknown;
  heroHeadline?: string | null;
  heroSubhead?: string | null;
  heroCtaLabel?: string | null;
  heroCtaHref?: string | null;
  aboutBody?: string | null;
  logoUrl?: string | null;
  heroImageUrl?: string | null;
  heroVideoUrl?: string | null;
  heroPosterUrl?: string | null;
  accentColor?: string | null;
} | null;

/** Event-level branding / content used as per-field fallbacks. */
export type EventPageFallbackFields = {
  name: string;
  description?: string | null;
  logoUrl?: string | null;
  bannerUrl?: string | null;
  themeAccentColor?: string | null;
  themePrimaryColor?: string | null;
};

/**
 * Which sections have real data to show. Keys omitted or false are treated as
 * no-data and will never render (even when visible in config).
 */
export type EventPageDataAvailability = Partial<
  Record<EventPageSectionKey, boolean>
>;

export type ResolvedEventPageConfig = {
  /** Ordered, visible, data-backed sections only. */
  sections: EventPageSectionKey[];
  /** Full ordered list with visibility (for the organizer editor). */
  sectionEntries: SectionConfigEntry[];
  heroHeadline: string;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  /** #1182: optional hero background video (autoplay muted loop, motion-gated). */
  heroVideoUrl: string | null;
  /** #1182: still shown under reduced-motion / before video load; falls back to heroImageUrl. */
  heroPosterUrl: string | null;
  /** Valid #rrggbb accent or null. */
  accentColor: string | null;
  /** WCAG-AA readable text color on accentColor (white if no accent). */
  accentTextColor: '#000000' | '#ffffff';
};

const SECTION_KEY_SET = new Set<string>(DEFAULT_SECTION_ORDER);

function isSectionKey(value: unknown): value is EventPageSectionKey {
  return typeof value === 'string' && SECTION_KEY_SET.has(value);
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Type-aware default section order + visibility (#117).
 * Conference (and unknown types) match the historical all-visible order.
 */
export function getDefaultSectionConfig(
  eventType?: string | null
): SectionConfigEntry[] {
  return getDefaultSectionEntriesForEventType(eventType).map((entry) => ({
    key: entry.key as EventPageSectionKey,
    visible: entry.visible,
  }));
}

/**
 * Parse EventPageConfig.sections JSON into a complete ordered list.
 * Unknown keys are dropped; missing default keys are appended with
 * type-aware visibility so partial configs never leave sections stranded.
 *
 * When `sections` is null/invalid, defaults vary by `eventType` (e.g. Dinner
 * hides CFP/tracks/sponsors). Explicit saved entries always win for keys
 * present in the JSON.
 */
export function parseSectionConfig(
  sections: unknown,
  eventType?: string | null
): SectionConfigEntry[] {
  const defaults = getDefaultSectionConfig(eventType);

  if (sections == null) {
    return defaults;
  }

  if (!Array.isArray(sections)) {
    return defaults;
  }

  const defaultVisibility = new Map(
    defaults.map((entry) => [entry.key, entry.visible] as const)
  );
  const seen = new Set<EventPageSectionKey>();
  const ordered: SectionConfigEntry[] = [];

  for (const raw of sections) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    if (!isSectionKey(entry.key)) continue;
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    ordered.push({
      key: entry.key,
      visible: entry.visible !== false,
    });
  }

  // Append missing keys using type-aware default visibility (not always true).
  for (const key of DEFAULT_SECTION_ORDER) {
    if (!seen.has(key)) {
      ordered.push({
        key,
        visible: defaultVisibility.get(key) !== false,
      });
    }
  }

  return ordered;
}

/**
 * Convert EventPageSection DB rows into a complete ordered section list.
 * Unknown/stale sectionKey values are dropped (never crash). Empty/null rows
 * return null so callers can fall back to EventPageConfig.sections JSON.
 */
export function sectionRowsToConfig(
  rows: EventPageSectionRow[] | null | undefined,
  eventType?: string | null
): SectionConfigEntry[] | null {
  if (rows == null || rows.length === 0) {
    return null;
  }

  const sorted = [...rows].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.sectionKey.localeCompare(b.sectionKey);
  });

  return parseSectionConfig(
    sorted.map((row) => ({
      key: row.sectionKey,
      visible: row.isVisible !== false,
    })),
    eventType
  );
}

/**
 * Resolve the effective section order + visibility for an event.
 * Prefer EventPageSection rows (#1213); fall back to EventPageConfig.sections
 * JSON (#318); then type-aware defaults.
 */
export function resolveSectionEntries(
  pageSectionRows: EventPageSectionRow[] | null | undefined,
  legacySectionsJson: unknown,
  eventType?: string | null
): SectionConfigEntry[] {
  return (
    sectionRowsToConfig(pageSectionRows, eventType) ??
    parseSectionConfig(legacySectionsJson ?? null, eventType)
  );
}

/**
 * Resolve public-page config: merge EventPageConfig over event defaults,
 * filter to visible + data-backed sections, pick WCAG-safe accent text color.
 *
 * Pass `eventType` so unconfigured events get type-sensible section defaults
 * (Dinner hides CFP/tracks/sponsors; Cohort hides expo/CFP; etc.).
 *
 * Pass `pageSectionRows` (#1213) when available — they override legacy
 * EventPageConfig.sections JSON for order and visibility.
 */
export function resolveEventPageConfig(
  config: EventPageConfigFields,
  fallback: EventPageFallbackFields,
  data: EventPageDataAvailability = {},
  eventType?: string | null,
  pageSectionRows?: EventPageSectionRow[] | null
): ResolvedEventPageConfig {
  const sectionEntries = resolveSectionEntries(
    pageSectionRows,
    config?.sections ?? null,
    eventType
  );

  const sections = sectionEntries
    .filter((entry) => entry.visible)
    .filter((entry) => {
      // Hero always has data (event name). Explicit false still omits it.
      if (entry.key === 'hero') {
        return data.hero !== false;
      }
      return data[entry.key] === true;
    })
    .map((entry) => entry.key);

  const heroHeadline =
    nonEmpty(config?.heroHeadline) ?? nonEmpty(fallback.name) ?? 'Event';

  // Hero subhead falls back to event description (matches the previous
  // zero-config hero). About is a separate block driven by aboutBody only so
  // we never double-render the same copy in both sections.
  const heroSubhead =
    nonEmpty(config?.heroSubhead) ?? nonEmpty(fallback.description);

  const heroCtaLabel = nonEmpty(config?.heroCtaLabel);
  const heroCtaHref = nonEmpty(config?.heroCtaHref);

  const aboutBody = nonEmpty(config?.aboutBody);

  const logoUrl = nonEmpty(config?.logoUrl) ?? nonEmpty(fallback.logoUrl);

  const heroImageUrl =
    nonEmpty(config?.heroImageUrl) ?? nonEmpty(fallback.bannerUrl);

  // #1182: hero background video is opt-in (no event-level fallback). The
  // poster is the reduced-motion / pre-load still; when the organizer leaves
  // it blank it falls back to the resolved hero image so a video hero always
  // has a legible frame to show when motion is suppressed.
  const heroVideoUrl = nonEmpty(config?.heroVideoUrl);
  const heroPosterUrl = nonEmpty(config?.heroPosterUrl) ?? heroImageUrl;

  // #661 accent authority: Event.themeAccentColor is canonical;
  // EventPageConfig.accentColor is legacy fallback only when Event is null.
  const accentColor = resolveCanonicalAccent({
    themeAccentColor: fallback.themeAccentColor,
    pageConfigAccentColor: config?.accentColor,
    themePrimaryColor: fallback.themePrimaryColor,
    isValidHex,
  });
  const accentTextColor = getReadableTextColor(accentColor);

  return {
    sections,
    sectionEntries,
    heroHeadline,
    heroSubhead,
    heroCtaLabel,
    heroCtaHref,
    aboutBody,
    logoUrl,
    heroImageUrl,
    heroVideoUrl,
    heroPosterUrl,
    accentColor,
    accentTextColor,
  };
}

/**
 * Build data-availability flags from common event landing signals.
 * Pure helper so page.tsx and tests share one definition of "has data".
 */
export function buildEventPageDataAvailability(flags: {
  /** True when EventPageConfig.aboutBody is non-empty (About section data). */
  hasAboutBody?: boolean;
  hasFeaturedSessions?: boolean;
  hasFeaturedSpeakers?: boolean;
  hasSponsors?: boolean;
  ticketSaleOpen?: boolean;
  cfpOpen?: boolean;
  scholarshipOpen?: boolean;
  hasTracks?: boolean;
  /**
   * #917: per-event sizzle reel URL (Event.sizzleVideoUrl). Pass true only
   * when a real video URL is set — no Organization fallback.
   */
  hasSizzleVideo?: boolean;
  /** #917: at least one published Session with isFeatured=true. */
  hasFeaturedKeynotes?: boolean;
  /** #917: at least one APPROVED + isHighlighted EventTestimonial. */
  hasHighlightedReviews?: boolean;
  isCompleted?: boolean;
  /**
   * #9: at least one hotel block, transit info, or (via Venue.parkingInfo,
   * reused not duplicated) parking info to show on the Travel section.
   */
  hasTravelInfo?: boolean;
}): EventPageDataAvailability {
  return {
    hero: true,
    about: Boolean(flags.hasAboutBody),
    schedule: Boolean(flags.hasFeaturedSessions),
    speakers: Boolean(flags.hasFeaturedSpeakers),
    sponsors: Boolean(flags.hasSponsors),
    tickets: Boolean(flags.ticketSaleOpen),
    cfp: Boolean(flags.cfpOpen),
    scholarships: Boolean(flags.scholarshipOpen),
    tracks: Boolean(flags.hasTracks),
    sizzle: Boolean(flags.hasSizzleVideo),
    keynotes: Boolean(flags.hasFeaturedKeynotes),
    reviews: Boolean(flags.hasHighlightedReviews),
    recap: Boolean(flags.isCompleted),
    travel: Boolean(flags.hasTravelInfo),
  };
}

/**
 * Convert organizer About body (plain text / light markdown) to safe HTML.
 * Escapes raw HTML first, then applies a small markdown subset. Never
 * executes scripts or injects unescaped markup.
 */
export function aboutBodyToSafeHtml(raw: string): string {
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  // If the organizer pasted HTML tags, strip tags to text then format.
  // (Policies store plain text; we follow that safe default.)
  const escaped = escapeHtml(text);

  const withInline = escaped
    // links: [label](https://...)
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" rel="noopener noreferrer" target="_blank" class="font-semibold text-nebula-600 underline-offset-2 hover:underline">$1</a>'
    )
    // bold **text**
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    // italic *text*
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

  const blocks = withInline.split(/\n{2,}/);
  return blocks
    .map((block) => {
      const lines = block.split('\n');
      // Unordered list when every non-empty line starts with - or *
      const listLines = lines.filter((l) => l.trim().length > 0);
      if (
        listLines.length > 0 &&
        listLines.every((l) => /^[-*]\s+/.test(l.trim()))
      ) {
        const items = listLines
          .map((l) => `<li>${l.trim().replace(/^[-*]\s+/, '')}</li>`)
          .join('');
        return `<ul class="list-disc space-y-1 pl-5">${items}</ul>`;
      }
      // Headings: # / ## / ###
      if (listLines.length === 1) {
        const h3 = listLines[0].match(/^###\s+(.+)$/);
        if (h3) return `<h3 class="text-lg font-semibold text-gray-900">${h3[1]}</h3>`;
        const h2 = listLines[0].match(/^##\s+(.+)$/);
        if (h2) return `<h2 class="text-xl font-semibold text-gray-900">${h2[1]}</h2>`;
        const h1 = listLines[0].match(/^#\s+(.+)$/);
        if (h1) return `<h2 class="text-2xl font-bold text-gray-900">${h1[1]}</h2>`;
      }
      return `<p class="leading-relaxed text-gray-700">${lines.join('<br />')}</p>`;
    })
    .join('\n');
}
