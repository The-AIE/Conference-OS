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

    const hasWebinarApiKey = Boolean(event.webinarApiKey?.trim());
    const fingerprint: EspConfigFingerprint = {
      espEnabled: event.espEnabled,
      espProvider: event.espProvider,
      espListId: event.espListId?.trim() || null,
      hasWebinarApiKey,
    };
    const key = fingerprintKey(fingerprint);
    const existing = map.get(key);
    if (existing) {
      existing.events.push({
        id: event.id,
        slug: event.slug,
        name: event.name,
      });
      if (!existing.webinarApiKeyPlain && hasWebinarApiKey) {
        existing.webinarApiKeyPlain = event.webinarApiKey!.trim();
      }
    } else {
      map.set(key, {
        fingerprint,
        events: [{ id: event.id, slug: event.slug, name: event.name }],
        webinarApiKeyPlain: hasWebinarApiKey
          ? event.webinarApiKey!.trim()
          : null,
      });
    }
  }

  return Array.from(map.values());
}
