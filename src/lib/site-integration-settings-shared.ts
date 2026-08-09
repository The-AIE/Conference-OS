/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for SiteIntegrationSettings backfill / divergence (#658).
 * Safe for scripts and unit tests (no server-only, no prisma, no secrets open).
 */

import type { EspProvider } from "@prisma/client";

export type SiteEspBinding = {
  espEnabled: boolean;
  espProvider: EspProvider | null;
  espListId: string | null;
};

export type EventEspSourceRow = {
  id: string;
  slug: string;
  name: string;
  espEnabled: boolean;
  espProvider: EspProvider | null;
  espListId: string | null;
  webinarApiKey: string | null;
};

export type EspConfigFingerprint = {
  espEnabled: boolean;
  espProvider: EspProvider | null;
  espListId: string | null;
  /** True when the event had a non-empty webinar API key (never the value). */
  hasWebinarApiKey: boolean;
};

export type DistinctEspConfigGroup = {
  fingerprint: EspConfigFingerprint;
  events: Array<{ id: string; slug: string; name: string }>;
  /** Raw Event.webinarApiKey for seed paths only — never send to clients. */
  webinarApiKeyPlain: string | null;
};

function fingerprintKey(fp: EspConfigFingerprint): string {
  return JSON.stringify({
    espEnabled: fp.espEnabled,
    espProvider: fp.espProvider,
    espListId: fp.espListId?.trim() || null,
    hasWebinarApiKey: fp.hasWebinarApiKey,
  });
}

export function espConfigFingerprintKey(
  fingerprint: EspConfigFingerprint,
): string {
  return fingerprintKey(fingerprint);
}

function eventHasAnyEspOrWebinar(row: EventEspSourceRow): boolean {
  return (
    row.espEnabled ||
    row.espProvider != null ||
    Boolean(row.espListId?.trim()) ||
    Boolean(row.webinarApiKey?.trim())
  );
}

/**
 * Group events that carry any ESP/webinar config by distinct combo.
 * Pure helper — no DB writes.
 */
export function groupDistinctEventEspConfigs(
  events: EventEspSourceRow[],
): DistinctEspConfigGroup[] {
  const map = new Map<string, DistinctEspConfigGroup>();

  for (const event of events) {
    if (!eventHasAnyEspOrWebinar(event)) continue;

    const webinarApiKeyTrimmed = event.webinarApiKey?.trim() || null;
    const hasWebinarApiKey = Boolean(webinarApiKeyTrimmed);
    const fingerprint: EspConfigFingerprint = {
      espEnabled: event.espEnabled,
      espProvider: event.espProvider,
      espListId: event.espListId?.trim() || null,
      hasWebinarApiKey,
    };
    // The public EspConfigFingerprint only ever exposes key *presence*
    // (hasWebinarApiKey), never the value — but the grouping key itself
    // must still distinguish two events that match on every displayed
    // field yet hold DIFFERENT webinar keys, or the second key silently
    // gets dropped when merged into the first event's group. The raw
    // value is appended here only for Map-key uniqueness; it is never
    // part of the returned fingerprint or any other caller-visible field.
    const key = `${fingerprintKey(fingerprint)}|${webinarApiKeyTrimmed ?? ""}`;
    const existing = map.get(key);
    if (existing) {
      existing.events.push({
        id: event.id,
        slug: event.slug,
        name: event.name,
      });
      // Same grouping key now guarantees every member shares the same
      // (or absent) webinar key, so this can only ever set it once.
      if (!existing.webinarApiKeyPlain && hasWebinarApiKey) {
        existing.webinarApiKeyPlain = webinarApiKeyTrimmed;
      }
    } else {
      map.set(key, {
        fingerprint,
        events: [{ id: event.id, slug: event.slug, name: event.name }],
        webinarApiKeyPlain: webinarApiKeyTrimmed,
      });
    }
  }

  return Array.from(map.values());
}
