/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Metadata } from "next";
import { format } from "date-fns";
import { publicAppUrl, resolvePublicAppOrigin } from "@/lib/public-app-url";
import { eventPageTitle } from "@/lib/page-title";
import {
  eventPublicOrigin,
  normalizeCustomDomain,
} from "@/lib/custom-domain-core";

export type EventMetadataSource = {
  name: string;
  slug: string;
  description?: string | null;
  bannerUrl?: string | null;
  logoUrl?: string | null;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  websiteUrl?: string | null;
  /** Use https://{customDomain} for canonical and Open Graph URLs when configured. */
  customDomain?: string | null;
  venue?: {
    city?: string | null;
    state?: string | null;
    name?: string | null;
  } | null;
  /** Optional page-config hero override when available. */
  heroImageUrl?: string | null;
};

function asDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function absoluteImageUrl(
  raw: string | null | undefined,
  origin: string
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
      return trimmed;
    }
    if (trimmed.startsWith("/")) {
      return `${origin}${trimmed}`;
    }
    return `${origin}/${trimmed}`;
  } catch {
    return null;
  }
}

function buildDescription(event: EventMetadataSource): string {
  const parts: string[] = [];
  const base =
    event.description?.trim() ||
    `Join us at ${event.name}`;
  parts.push(base);

  const start = asDate(event.startDate);
  const end = asDate(event.endDate);
  if (start && end) {
    const sameDay =
      format(start, "yyyy-MM-dd") === format(end, "yyyy-MM-dd");
    const dateBit = sameDay
      ? format(start, "MMMM d, yyyy")
      : `${format(start, "MMMM d")} – ${format(end, "MMMM d, yyyy")}`;
    parts.push(dateBit);
  } else if (start) {
    parts.push(format(start, "MMMM d, yyyy"));
  }

  const city = event.venue?.city?.trim();
  const state = event.venue?.state?.trim();
  if (city && state) parts.push(`${city}, ${state}`);
  else if (city) parts.push(city);
  else if (event.venue?.name?.trim()) parts.push(event.venue.name.trim());

  // Social previews truncate; keep a reasonable length.
  const joined = parts.join(" · ");
  return joined.length > 300 ? `${joined.slice(0, 297)}…` : joined;
}

/**
 * Per-event Open Graph / Twitter / canonical metadata so shares sell the
 * event, not the ConferenceOS product shell.
 */
export function buildEventMetadata(
  event: EventMetadataSource,
  options?: {
    /** Extra title suffix for subpages, e.g. "Schedule". */
    section?: string | null;
    /** Override path (default `/events/{slug}`). Leading slash required. */
    path?: string;
  }
): Metadata {
  const custom = normalizeCustomDomain(event.customDomain);
  const origin = custom
    ? eventPublicOrigin(custom)
    : resolvePublicAppOrigin();
  const path = options?.path ?? `/events/${event.slug}`;
  // On a custom domain, prefer root-relative public paths when the path is
  // the event home so `https://conf.example.com/` is canonical, not
  // `https://conf.example.com/events/slug`.
  let canonicalPath = path;
  if (custom && path === `/events/${event.slug}`) {
    canonicalPath = "/";
  } else if (custom && path.startsWith(`/events/${event.slug}/`)) {
    canonicalPath = path.slice(`/events/${event.slug}`.length) || "/";
  }
  const canonical = custom
    ? `${origin}${canonicalPath === "/" ? "" : canonicalPath}` || origin
    : publicAppUrl(path);
  const section = options?.section?.trim();
  const title = section ? eventPageTitle(section, event.name) : event.name;
  const description = buildDescription(event);

  const imageCandidate =
    absoluteImageUrl(event.heroImageUrl, origin) ??
    absoluteImageUrl(event.bannerUrl, origin) ??
    absoluteImageUrl(event.logoUrl, origin);

  const images = imageCandidate
    ? [
        {
          url: imageCandidate,
          alt: `${event.name} cover image`,
        },
      ]
    : undefined;

  return {
    title,
    description,
    metadataBase: new URL(origin),
    alternates: {
      canonical,
    },
    openGraph: {
      type: "website",
      siteName: "ConferenceOS",
      title,
      description,
      url: canonical,
      ...(images ? { images } : {}),
    },
    twitter: {
      card: images ? "summary_large_image" : "summary",
      title,
      description,
      ...(images ? { images: [imageCandidate!] } : {}),
    },
  };
}

/** Prisma `select` that gives buildEventMetadata everything it can use. */
export const EVENT_METADATA_SELECT = {
  name: true,
  slug: true,
  cfpOpen: true,
  cfpCloseDate: true,
  timezone: true,
  status: true,
  eventType: true,
  description: true,
  bannerUrl: true,
  logoUrl: true,
  startDate: true,
  endDate: true,
  customDomain: true,
  venue: { select: { name: true, city: true, state: true } },
} as const;

/**
 * Build canonical, Open Graph, and Twitter metadata for /events/{slug}/{subpath} with the shared
 * Section — Event title. A supplied description replaces the generic event blurb.
 */
export function eventSubpageMetadata(
  event: EventMetadataSource,
  section: string,
  subpath: string,
  description?: string
): Metadata {
  const meta = buildEventMetadata(event, {
    section,
    path: `/events/${event.slug}${subpath}`,
  });
  if (!description) return meta;
  return {
    ...meta,
    description,
    openGraph: { ...meta.openGraph, description },
    twitter: { ...meta.twitter, description },
  };
}
