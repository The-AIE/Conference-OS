/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { settingsRecord } from "./action-result";
import { NOTIFICATION_TRIGGERS, settingsRefusal } from "@/lib/settings-contract";
export { DELETE_REFUSAL, TRACKING_FAILURE, integrationErrors } from "@/lib/settings-contract";
const own = Object.hasOwn;
const acknowledged = () => ({ ok: true, data: null });
// Project only acknowledgements or typed refusals; never serialize an entire Prisma row.
export function rowResult(value: unknown): unknown {
  if (settingsRecord(value) && !own(value, "ok") && own(value, "id") &&
      typeof value.id === "string" && value.id.length > 0) return acknowledged();
  if (settingsRecord(value) && value.ok === false) return value;
}
export function travelResult(value: unknown): unknown {
  if (settingsRecord(value) && value.ok === false) return value;
  if (!settingsRecord(value) || !own(value, "travelContent") || !own(value, "updatedAt")) return;
  const content = value.travelContent;
  if (settingsRecord(content) &&
    Array.isArray(content.hotels) &&
    (content.transitInfo === null || typeof content.transitInfo === "string") &&
    (value.updatedAt instanceof Date
      ? Number.isFinite(value.updatedAt.getTime()) : typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt))))
    return acknowledged();
}
export function declaredSuccess(value: unknown): unknown {
  if (settingsRecord(value) && own(value, "success") && value.success === true) return acknowledged();
  if (settingsRecord(value) && value.ok === false) return value;
}
export function trackingResult(value: unknown): unknown {
  if (settingsRecord(value) && own(value, "ok") && value.ok === true && Object.keys(value).length === 1) return acknowledged();
  return value;
}
export function deleteResult(value: unknown): unknown {
  if (!settingsRecord(value)) return;
  if (own(value, "ok") && value.ok === true && Object.keys(value).length === 1) return acknowledged();
  if (own(value, "ok") && value.ok === false && own(value, "code") && value.code === "volunteer_records") return settingsRefusal('volunteer_records');
}
export function integrationResult(value: unknown, test = false): unknown {
  if (!settingsRecord(value) || !own(value, "success")) return;
  if (value.success === false && own(value, "code"))
    return value.code === 'provider_rejected' && test ? settingsRefusal('provider_rejected') : undefined;
  if (value.success === false && own(value, "error")) return { ok: false, error: value.error };
  if (value.success !== true) return;
  if (test) return value.skipped === undefined || value.skipped === false ? acknowledged() : undefined;
  const data = value.settings;
  if (
    own(value, "settings") && settingsRecord(data) &&
    own(data, "configured") && typeof data.configured === "boolean" &&
    own(data, "enabled") && typeof data.enabled === "boolean" &&
    own(data, "triggers") && Array.isArray(data.triggers) &&
    data.triggers.every(trigger => (NOTIFICATION_TRIGGERS as readonly unknown[]).includes(trigger))
  ) {
    return { ok: true, data: { configured: data.configured, enabled: data.enabled, triggers: data.triggers } };
  }
}
