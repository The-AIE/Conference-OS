/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Deployment-wide SiteIntegrationSettings singleton (#658).
 *
 * Migrates Event.espProvider / espListId / espEnabled / webinarApiKey into
 * one site-level row. Event columns remain on the schema (deprecated) until
 * a later PR drops them; runtime prefers the site row when present.
 *
 * Backfill is idempotent and never silently picks among divergent
 * per-event configs. webinarApiKey is sealed at rest via
 * sealSiteWebinarApiKey — never log the opened value.
 */

import type { EspProvider, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  openSiteWebinarApiKey,
  sealSiteWebinarApiKey,
  webinarApiKeyStatus,
} from "@/lib/site-integration-settings-encryption";
import {
  espConfigFingerprintKey,
  groupDistinctEventEspConfigs,
  type DistinctEspConfigGroup,
  type EventEspSourceRow,
  type SiteEspBinding,
} from "@/lib/site-integration-settings-shared";
import {
  adsChannelToggleField,
  DEFAULT_ADS_CHANNEL_TOGGLES,
  resolveAdsChannelTogglesFromRow,
  type AdsChannelToggles,
} from "@/lib/promotions/ads-channel-toggles";
import type { AdChannelId } from "@/lib/promotions/channels/types";

export type {
  DistinctEspConfigGroup,
  EspConfigFingerprint,
  EventEspSourceRow,
  SiteEspBinding,
} from "@/lib/site-integration-settings-shared";

export type { AdsChannelToggles } from "@/lib/promotions/ads-channel-toggles";

export { espConfigFingerprintKey, groupDistinctEventEspConfigs };

export type SiteIntegrationSettingsView = SiteEspBinding & {
  id: string;
  webinarApiKeyConfigured: boolean;
  webinarApiKeyLast4: string | null;
  metaAdsEnabled: boolean;
  linkedInAdsEnabled: boolean;
  googleAdsEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type ResolveSiteSettingsResult =
  | {
      status: "ready";
      settings: SiteIntegrationSettingsView;
      /** True when this call auto-seeded from a single unanimous event combo. */
      autoBackfilled: boolean;
    }
  | {
      status: "empty";
      settings: null;
      autoBackfilled: false;
    }
  | {
      status: "divergent";
      settings: null;
      autoBackfilled: false;
      groups: DistinctEspConfigGroup[];
    };

type DbClient = PrismaClient | Prisma.TransactionClient;

function toView(row: {
  id: string;
  espEnabled: boolean;
  espProvider: EspProvider | null;
  espListId: string | null;
  webinarApiKey: string | null;
  metaAdsEnabled?: boolean;
  linkedInAdsEnabled?: boolean;
  googleAdsEnabled?: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SiteIntegrationSettingsView {
  const keyStatus = webinarApiKeyStatus(row.webinarApiKey);
  const ads = resolveAdsChannelTogglesFromRow(row);
  return {
    id: row.id,
    espEnabled: row.espEnabled,
    espProvider: row.espProvider,
    espListId: row.espListId,
    webinarApiKeyConfigured: keyStatus.configured,
    webinarApiKeyLast4: keyStatus.last4,
    metaAdsEnabled: ads.metaAdsEnabled,
    linkedInAdsEnabled: ads.linkedInAdsEnabled,
    googleAdsEnabled: ads.googleAdsEnabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function loadEventEspSourceRows(
  db: DbClient = prisma,
): Promise<EventEspSourceRow[]> {
  return db.event.findMany({
    select: {
      id: true,
      slug: true,
      name: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
      webinarApiKey: true,
    },
    orderBy: [{ startDate: "desc" }, { name: "asc" }],
  });
}

/**
 * Idempotent backfill probe. Does not write when multiple distinct combos
 * exist. When exactly one combo exists and no site row yet, creates the
 * singleton (webinarApiKey sealed). Safe to call from admin read paths.
 */
export async function ensureSiteIntegrationSettings(
  db: DbClient = prisma,
): Promise<ResolveSiteSettingsResult> {
  const existing = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
  });
  if (existing) {
    return {
      status: "ready",
      settings: toView(existing),
      autoBackfilled: false,
    };
  }

  const events = await loadEventEspSourceRows(db);
  const groups = groupDistinctEventEspConfigs(events);

  if (groups.length === 0) {
    return { status: "empty", settings: null, autoBackfilled: false };
  }

  if (groups.length > 1) {
    // Strip plaintext webinar keys before returning (UI must not receive them).
    return {
      status: "divergent",
      settings: null,
      autoBackfilled: false,
      groups: groups.map((g) => ({
        fingerprint: g.fingerprint,
        events: g.events,
        webinarApiKeyPlain: null,
      })),
    };
  }

  const only = groups[0]!;
  const created = await seedSiteIntegrationSettingsFromGroup(only, db);
  return {
    status: "ready",
    settings: toView(created),
    autoBackfilled: true,
  };
}

/**
 * Seed the singleton from an explicit distinct-config group (admin pick
 * under divergence, or auto path with a single group). Seals webinar key.
 * No-ops (returns existing) if a row already exists.
 */
export async function seedSiteIntegrationSettingsFromGroup(
  group: DistinctEspConfigGroup,
  db: DbClient = prisma,
): Promise<{
  id: string;
  espEnabled: boolean;
  espProvider: EspProvider | null;
  espListId: string | null;
  webinarApiKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}> {
  const existing = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
  });
  if (existing) return existing;

  const sealedKey = sealSiteWebinarApiKey(group.webinarApiKeyPlain);

  return db.siteIntegrationSettings.create({
    data: {
      espEnabled: group.fingerprint.espEnabled,
      espProvider: group.fingerprint.espProvider,
      espListId: group.fingerprint.espListId,
      webinarApiKey: sealedKey,
    },
  });
}

/**
 * Admin-chosen seed when multiple event configs diverge. Reloads events so
 * the webinar key is sealed from source data, never from a client payload.
 */
export async function seedSiteSettingsFromFingerprintKey(
  key: string,
  db: DbClient = prisma,
): Promise<
  | { ok: true; settings: SiteIntegrationSettingsView }
  | { ok: false; error: string }
> {
  const existing = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
  });
  if (existing) {
    return { ok: true, settings: toView(existing) };
  }

  const events = await loadEventEspSourceRows(db);
  const groups = groupDistinctEventEspConfigs(events);
  const match = groups.find(
    (g) => espConfigFingerprintKey(g.fingerprint) === key,
  );
  if (!match) {
    return {
      ok: false,
      error:
        "That configuration is no longer present among events. Refresh and try again.",
    };
  }

  const created = await seedSiteIntegrationSettingsFromGroup(match, db);
  return { ok: true, settings: toView(created) };
}

/**
 * Read the site singleton for admin UI. Runs auto-backfill when safe.
 * Never returns the live webinarApiKey — only configured + last4.
 */
export async function getSiteIntegrationSettingsForAdmin(
  db: DbClient = prisma,
): Promise<ResolveSiteSettingsResult> {
  return ensureSiteIntegrationSettings(db);
}

/**
 * Read-only runtime lookup of the site singleton — a single indexed
 * `findFirst`, never a full `Event` table scan and never a write. Callers
 * needing the admin-only auto-backfill/seed behavior use
 * `ensureSiteIntegrationSettings` (or `getSiteIntegrationSettingsForAdmin`)
 * directly instead.
 */
async function findSiteEspBindingRow(
  db: DbClient,
): Promise<SiteEspBinding | null> {
  const row = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
    select: { espEnabled: true, espProvider: true, espListId: true },
  });
  return row;
}

/**
 * ESP binding for runtime (sync, newsletter). Prefer the site row when
 * present. Falls back to the optional event-shaped binding so existing
 * deployments keep working until an admin visits the site ESP settings
 * page and the singleton gets seeded there (or via the operator backfill
 * script) — this never seeds itself.
 *
 * Deliberately does NOT call `ensureSiteIntegrationSettings`: that
 * function can scan every `Event` row and INSERT the singleton, which is
 * safe from admin surfaces but not from hot/unauthenticated runtime paths
 * (ESP sync, the public `/api/subscribe` route) — see #658 code review.
 *
 * Never opens or returns webinarApiKey.
 */
export async function resolveEspBinding(options?: {
  /** Legacy Event ESP columns used only as dual-read fallback. */
  eventFallback?: SiteEspBinding | null;
  db?: DbClient;
}): Promise<SiteEspBinding> {
  const db = options?.db ?? prisma;
  const row = await findSiteEspBindingRow(db);

  if (row) {
    return row;
  }

  if (options?.eventFallback) {
    return {
      espEnabled: options.eventFallback.espEnabled,
      espProvider: options.eventFallback.espProvider,
      espListId: options.eventFallback.espListId,
    };
  }

  return {
    espEnabled: false,
    espProvider: null,
    espListId: null,
  };
}

export type UpdateSiteIntegrationSettingsInput = {
  espEnabled: boolean;
  espProvider: EspProvider | null;
  espListId: string | null;
  /**
   * When undefined, leave webinarApiKey unchanged.
   * When null or '', clear the stored key.
   * When a non-empty string, seal and store the new key.
   */
  webinarApiKey?: string | null;
};

/**
 * Create or update the singleton. webinarApiKey is sealed when provided.
 * Does not touch Event columns (deprecated dual-read sources).
 */
export async function upsertSiteIntegrationSettings(
  input: UpdateSiteIntegrationSettingsInput,
  db: DbClient = prisma,
): Promise<SiteIntegrationSettingsView> {
  const existing = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
  });

  const baseData = {
    espEnabled: input.espEnabled,
    // Keep the binding while disabled so re-enabling does not require the
    // admin to re-enter the provider and list id from memory. Runtime
    // callers (resolveEspBinding consumers) already gate on espEnabled
    // alone, so a disabled-but-populated row has no behavioral effect.
    espProvider: input.espProvider,
    espListId: input.espListId,
  };

  if (existing) {
    const data: Prisma.SiteIntegrationSettingsUpdateInput = { ...baseData };
    if (input.webinarApiKey !== undefined) {
      const trimmed = input.webinarApiKey?.trim() ?? "";
      data.webinarApiKey = trimmed ? sealSiteWebinarApiKey(trimmed) : null;
    }
    const updated = await db.siteIntegrationSettings.update({
      where: { id: existing.id },
      data,
    });
    return toView(updated);
  }

  const createKey =
    input.webinarApiKey !== undefined
      ? (() => {
          const trimmed = input.webinarApiKey?.trim() ?? "";
          return trimmed ? sealSiteWebinarApiKey(trimmed) : null;
        })()
      : null;

  const created = await db.siteIntegrationSettings.create({
    data: {
      ...baseData,
      webinarApiKey: createKey,
    },
  });
  return toView(created);
}

/**
 * Open the site webinar API key for a server-only consumer that actually
 * needs the live secret. Prefer webinarApiKeyStatus for any UI.
 * Never log the return value.
 */
export async function openSiteWebinarApiKeyForServer(
  db: DbClient = prisma,
): Promise<string | null> {
  const row = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
    select: { webinarApiKey: true },
  });
  return openSiteWebinarApiKey(row?.webinarApiKey);
}

/**
 * Deployment-wide paid-ad channel toggles (#1219).
 * Settings row authoritative; absent row → all channels enabled (env fallback).
 * Never returns credentials or raw account ids.
 */
export async function resolveAdsChannelToggles(
  db: DbClient = prisma,
): Promise<AdsChannelToggles> {
  const row = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
    select: {
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    },
  });
  return resolveAdsChannelTogglesFromRow(row);
}

export async function isAdsChannelEnabledForSite(
  channel: AdChannelId,
  db: DbClient = prisma,
): Promise<boolean> {
  const toggles = await resolveAdsChannelToggles(db);
  switch (channel) {
    case "meta":
      return toggles.metaAdsEnabled;
    case "linkedin":
      return toggles.linkedInAdsEnabled;
    case "google":
      return toggles.googleAdsEnabled;
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}

/**
 * Error thrown when the first ads-toggle write would create a site row while
 * per-event ESP configs still diverge. Creating a blank row would become
 * authoritative for resolveEspBinding and silently stop newsletter/sync.
 */
export class AdsChannelToggleEspConflictError extends Error {
  readonly groups: DistinctEspConfigGroup[];

  constructor(groups: DistinctEspConfigGroup[]) {
    super(
      "Cannot save ad channel toggles yet: this site still has divergent event-level ESP settings. Resolve site ESP settings first so the live integration is not replaced by an empty row.",
    );
    this.name = "AdsChannelToggleEspConflictError";
    // Strip webinar key plaintext before attaching to the error object.
    this.groups = groups.map((g) => ({
      fingerprint: g.fingerprint,
      events: g.events,
      webinarApiKeyPlain: null,
    }));
  }
}

/**
 * Create-or-update only the paid-ad toggle columns on the singleton.
 *
 * First write is careful: never create a blank ESP-authoritative row while
 * legacy Event ESP bindings still exist. Unanimous legacy configs are
 * backfilled (via ensureSiteIntegrationSettings); divergent configs fail
 * closed so organizers resolve ESP on the site settings page first.
 */
export async function upsertAdsChannelToggles(
  input: Partial<AdsChannelToggles>,
  db: DbClient = prisma,
): Promise<AdsChannelToggles> {
  const patch: Prisma.SiteIntegrationSettingsUpdateInput = {};
  if (typeof input.metaAdsEnabled === "boolean") {
    patch.metaAdsEnabled = input.metaAdsEnabled;
  }
  if (typeof input.linkedInAdsEnabled === "boolean") {
    patch.linkedInAdsEnabled = input.linkedInAdsEnabled;
  }
  if (typeof input.googleAdsEnabled === "boolean") {
    patch.googleAdsEnabled = input.googleAdsEnabled;
  }

  const existing = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
  });

  if (existing) {
    if (Object.keys(patch).length === 0) {
      return resolveAdsChannelTogglesFromRow(existing);
    }
    const updated = await db.siteIntegrationSettings.update({
      where: { id: existing.id },
      data: patch,
    });
    return resolveAdsChannelTogglesFromRow(updated);
  }

  // No site row yet. Backfill unanimous legacy ESP before this row becomes
  // authoritative for resolveEspBinding (which stops dual-reading Event
  // columns as soon as any site row exists).
  const probe = await ensureSiteIntegrationSettings(db);
  if (probe.status === "divergent") {
    throw new AdsChannelToggleEspConflictError(probe.groups);
  }

  // ensureSiteIntegrationSettings may have just seeded a unanimous row.
  const afterProbe = await db.siteIntegrationSettings.findFirst({
    orderBy: { createdAt: "asc" },
  });

  if (afterProbe) {
    if (Object.keys(patch).length === 0) {
      return resolveAdsChannelTogglesFromRow(afterProbe);
    }
    const updated = await db.siteIntegrationSettings.update({
      where: { id: afterProbe.id },
      data: patch,
    });
    return resolveAdsChannelTogglesFromRow(updated);
  }

  // Truly empty site (no legacy event ESP) — safe to create with disabled ESP.
  const created = await db.siteIntegrationSettings.create({
    data: {
      espEnabled: false,
      espProvider: null,
      espListId: null,
      metaAdsEnabled:
        typeof input.metaAdsEnabled === "boolean"
          ? input.metaAdsEnabled
          : DEFAULT_ADS_CHANNEL_TOGGLES.metaAdsEnabled,
      linkedInAdsEnabled:
        typeof input.linkedInAdsEnabled === "boolean"
          ? input.linkedInAdsEnabled
          : DEFAULT_ADS_CHANNEL_TOGGLES.linkedInAdsEnabled,
      googleAdsEnabled:
        typeof input.googleAdsEnabled === "boolean"
          ? input.googleAdsEnabled
          : DEFAULT_ADS_CHANNEL_TOGGLES.googleAdsEnabled,
    },
  });
  return resolveAdsChannelTogglesFromRow(created);
}

/**
 * Set a single channel toggle. Returns the full resolved toggle map.
 */
export async function setAdsChannelToggle(
  channel: AdChannelId,
  enabled: boolean,
  db: DbClient = prisma,
): Promise<AdsChannelToggles> {
  const field = adsChannelToggleField(channel);
  return upsertAdsChannelToggles({ [field]: enabled }, db);
}
