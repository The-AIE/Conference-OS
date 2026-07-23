/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Map Beehiiv Webinar DTOs onto VirtualSession fields (issue #468).
 *
 * Pure helpers — no network, no Prisma. Server actions own create/link and
 * persist; the public page keeps using resolveVirtualSessionJoinUrl /
 * resolveVirtualSessionRegistrationUrl with the stored URL fields.
 */

import type {
  BeehiivWebinar,
  BeehiivWebinarsResult,
} from "@/lib/esp/beehiiv-webinars";

/** Fields written onto VirtualSession after a successful create or link. */
export interface VirtualSessionBeehiivFields {
  externalId: string;
  registrationUrl: string | null;
  joinUrl: string | null;
  hostUrl: string | null;
  recordingUrl: string | null;
}

function pickRawString(
  raw: Record<string, unknown> | undefined,
  keys: string[],
): string | null {
  if (!raw) return null;
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Project a Beehiiv webinar DTO into VirtualSession URL/id fields.
 * Missing URLs stay null so manual override fields remain usable.
 */
export function mapBeehiivWebinarToVirtualSessionFields(
  webinar: BeehiivWebinar,
): VirtualSessionBeehiivFields {
  const id = webinar.id?.trim() ?? "";
  const registrationUrl = webinar.registrationUrl?.trim() || null;
  const joinUrl = webinar.joinUrl?.trim() || registrationUrl;
  const hostUrl =
    pickRawString(webinar.raw, [
      "host_url",
      "hostUrl",
      "presenter_url",
      "presenterUrl",
    ]) || null;
  const recordingUrl = webinar.recordingUrl?.trim() || null;

  return {
    externalId: id,
    registrationUrl,
    joinUrl,
    hostUrl,
    recordingUrl,
  };
}

/**
 * Merge API-filled fields with organizer overrides. Explicit non-empty
 * overrides win so manual URL fields remain the fallback when the API is
 * unavailable or returns partial data.
 */
export function mergeBeehiivFieldsWithOverrides(
  fromApi: VirtualSessionBeehiivFields,
  overrides?: {
    registrationUrl?: string | null;
    joinUrl?: string | null;
    hostUrl?: string | null;
    recordingUrl?: string | null;
  },
): VirtualSessionBeehiivFields {
  const pick = (
    override: string | null | undefined,
    fallback: string | null,
  ): string | null => {
    if (override === undefined) return fallback;
    const trimmed = override?.trim() ?? "";
    return trimmed || fallback;
  };

  return {
    externalId: fromApi.externalId,
    registrationUrl: pick(overrides?.registrationUrl, fromApi.registrationUrl),
    joinUrl: pick(overrides?.joinUrl, fromApi.joinUrl),
    hostUrl: pick(overrides?.hostUrl, fromApi.hostUrl),
    recordingUrl: pick(overrides?.recordingUrl, fromApi.recordingUrl),
  };
}

/** User-safe message for create/link failures — never includes secrets. */
export function formatBeehiivVirtualSessionMapError(
  result: Exclude<BeehiivWebinarsResult<unknown>, { status: "ok" }>,
): string {
  switch (result.status) {
    case "not_configured":
      return (
        "Beehiiv is not configured for this deployment. Set BEEHIIV_API_KEY and " +
        "BEEHIIV_PUBLICATION_ID, or paste webinar URLs manually below. " +
        "Check Integrations for connection status."
      );
    case "not_supported":
      return (
        "Beehiiv's public API does not expose webinar create/link yet. " +
        "Paste the webinar registration/join URLs manually (and optional webinar id). " +
        "Automation will light up when Beehiiv ships webinar endpoints."
      );
    case "error":
      return result.message?.trim()
        ? result.message
        : "Could not reach Beehiiv for this webinar. Use manual URLs as a fallback.";
    default:
      return "Beehiiv webinar mapping failed. Use manual URLs as a fallback.";
  }
}

/**
 * Build create-webinar payload from a ConferenceOS session row.
 * Dates are sent as ISO-8601 when present.
 */
export function buildCreateBeehiivWebinarInput(session: {
  title: string;
  description?: string | null;
  startTime: Date | string;
  endTime?: Date | string | null;
}): {
  name: string;
  description?: string;
  startsAt?: string;
  endsAt?: string;
} {
  const name = session.title?.trim() || "Untitled session";
  const description = session.description?.trim() || undefined;
  const startsAt = toIso(session.startTime);
  const endsAt = session.endTime != null ? toIso(session.endTime) : undefined;
  return {
    name,
    ...(description ? { description } : {}),
    ...(startsAt ? { startsAt } : {}),
    ...(endsAt ? { endsAt } : {}),
  };
}

function toIso(value: Date | string): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
