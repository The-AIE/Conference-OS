/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { settingsRecord, type SettingsActionResult } from "./action-result";
export const DELETE_REFUSAL =
  "This event cannot be deleted because volunteer program records are preserved. A saved program, profile, waiver version, acceptance, or benefit grant stays with the event. Disabling applications does not remove those records.";
export const TRACKING_FAILURE =
  "Custom snippets must be <script src> tags from an approved host. Contact support to add a new provider.";
const own = (value: Record<string, unknown>, key: string) =>
  Object.hasOwn(value, key);
// Existing row-returning actions stay unchanged. Project only the acknowledgement;
// dates, provider objects and the rest of a Prisma row never enter the new contract.
export function rowResult(
  value: unknown,
): SettingsActionResult<null> | undefined {
  if (
    settingsRecord(value) &&
    !own(value, "ok") &&
    own(value, "id") &&
    typeof value.id === "string" &&
    value.id.length > 0
  )
    return { ok: true, data: null };
}
export function travelResult(
  value: unknown,
): SettingsActionResult<null> | undefined {
  if (
    !settingsRecord(value) ||
    !own(value, "travelContent") ||
    !own(value, "updatedAt")
  )
    return;
  const content = value.travelContent;
  if (
    settingsRecord(content) &&
    Array.isArray(content.hotels) &&
    (content.transitInfo === null || typeof content.transitInfo === "string") &&
    (value.updatedAt instanceof Date
      ? Number.isFinite(value.updatedAt.getTime())
      : typeof value.updatedAt === "string" &&
        Number.isFinite(Date.parse(value.updatedAt)))
  )
    return { ok: true, data: null };
}
export function declaredSuccess(
  value: unknown,
): SettingsActionResult<null> | undefined {
  if (settingsRecord(value) && own(value, "success") && value.success === true)
    return { ok: true, data: null };
}
export function trackingResult(value: unknown): unknown {
  if (
    settingsRecord(value) &&
    own(value, "ok") &&
    value.ok === true &&
    Object.keys(value).length === 1
  )
    return { ok: true, data: null };
  return value;
}
export function deleteResult(value: unknown): unknown {
  if (!settingsRecord(value)) return;
  if (own(value, "ok") && value.ok === true && Object.keys(value).length === 1)
    return { ok: true, data: null };
  if (
    own(value, "ok") &&
    value.ok === false &&
    own(value, "code") &&
    value.code === "volunteer_records" &&
    own(value, "message") &&
    value.message === DELETE_REFUSAL
  )
    return { ok: false, error: DELETE_REFUSAL };
}
export const integrationErrors = (provider: "Slack" | "Discord") => [
  `Invalid ${provider} configuration`,
  `Choose valid ${provider} notification triggers`,
  "Event not found",
  `Enter a valid ${provider} Incoming Webhook URL before saving this integration`,
  `${provider} not configured`,
  `${provider} webhook URL is invalid`,
  `Stored ${provider} webhook could not be decrypted`,
  `${provider} request timed out`,
  `${provider} provider request failed`,
];
export function integrationResult(value: unknown, test = false): unknown {
  if (!settingsRecord(value) || !own(value, "success")) return;
  if (value.success === false && own(value, "error"))
    return { ok: false, error: value.error };
  if (value.success !== true) return;
  if (test)
    return value.skipped === undefined || value.skipped === false
      ? { ok: true, data: null }
      : undefined;
  const data = value.settings;
  if (
    own(value, "settings") &&
    settingsRecord(data) &&
    own(data, "configured") &&
    typeof data.configured === "boolean" &&
    own(data, "enabled") &&
    typeof data.enabled === "boolean" &&
    own(data, "triggers") &&
    Array.isArray(data.triggers) &&
    data.triggers.every((trigger) =>
      [
        "ANNOUNCEMENT",
        "NEW_REGISTRATION",
        "CFP_SUBMISSION",
        "TICKET_MILESTONE",
        "PRODUCTION_TASK",
      ].includes(trigger),
    )
  ) {
    return {
      ok: true,
      data: {
        configured: data.configured,
        enabled: data.enabled,
        triggers: data.triggers,
      },
    };
  }
}
