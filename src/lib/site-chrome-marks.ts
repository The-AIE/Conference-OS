/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { MarqueeEntry } from '@/components/company-marquee';
import { parsePlaceConfig, type PlaceConfig } from '@/components/homepage/place-config';
import type { SiteChromeConfig } from '@/lib/site-chrome-config';

/** PLACE section on a campaign plan, or null when it is absent or unreadable. */
export function placeSectionConfig(
  sections: readonly { type?: string; config?: unknown }[] | null | undefined,
): PlaceConfig | null {
  const section = sections?.find((item) => item?.type === 'PLACE');
  if (!section) return null;
  return parsePlaceConfig(section.config);
}

/**
 * Host used to look up a mark. `www.` is stripped once; other subdomains
 * stay. Invalid or non-http(s) URLs have no host.
 */
export function orgMarkDomain(sourceHref: string | null | undefined): string | null {
  if (typeof sourceHref !== 'string') return null;
  const trimmed = sourceHref.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  let host = url.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host.startsWith('www.')) host = host.slice(4);
  if (!host.includes('.')) return null;
  return host;
}

/** Public path of a configured mark, or null when this host has none. */
export function orgMarkSrc(
  sourceHref: string | null | undefined,
  marks: SiteChromeConfig['marks'],
): string | null {
  const domain = orgMarkDomain(sourceHref);
  if (!domain || !Object.hasOwn(marks, domain)) return null;
  return `/org-marks/${domain}.svg`;
}

export function placeMarkEntries(
  place: PlaceConfig | null,
  marks: SiteChromeConfig['marks'],
): MarqueeEntry[] {
  if (!place) return [];
  const seen = new Set<string>();
  const entries: MarqueeEntry[] = [];
  for (const sector of place.sectors) {
    for (const organization of sector.organizations) {
      const imageUrl = orgMarkSrc(organization.sourceHref, marks);
      if (!imageUrl || seen.has(imageUrl)) continue;
      seen.add(imageUrl);
      entries.push({ name: organization.name, imageUrl, kind: 'company' });
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return entries;
}

/**
 * When the install asks for place marks and at least one resolves, those
 * marks replace the attendee logos. No catalog, no matches, or the flag
 * off keeps the attendee list. A null place is not a match.
 */
export function selectAttendeeMarquee(
  attendees: readonly MarqueeEntry[],
  place: PlaceConfig | null,
  chrome: Pick<SiteChromeConfig, 'marquee' | 'marks'>,
): MarqueeEntry[] {
  if (!chrome.marquee.preferPlaceMarks) return [...attendees];
  const marks = placeMarkEntries(place, chrome.marks);
  return marks.length > 0 ? marks : [...attendees];
}
