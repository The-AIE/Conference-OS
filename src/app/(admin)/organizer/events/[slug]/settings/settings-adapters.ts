/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { settingsRecord } from "./action-result";
import { NOTIFICATION_TRIGGERS, settingsRefusal } from "@/lib/settings-contract";
export { DELETE_REFUSAL, TRACKING_FAILURE, integrationErrors } from "@/lib/settings-contract";
const own = Object.hasOwn;
const owns = (value: unknown, ...keys: string[]): value is Record<string, unknown> => settingsRecord(value) && keys.every(key => own(value, key));
const acknowledged = () => ({ ok: true, data: null });
// Project only acknowledgements or typed refusals; never serialize an entire Prisma row.
export function rowResult(value: unknown): unknown {
  if (settingsRecord(value) && !own(value, "ok") && own(value, "id") && typeof value.id === "string" && value.id.length > 0) return acknowledged();
  if (settingsRecord(value) && value.ok === false) return value;
}
export function travelResult(value: unknown): unknown {
  if (settingsRecord(value) && value.ok === false) return value;
  if (!owns(value, "travelContent", "updatedAt")) return;
  const content = value.travelContent;
  if (settingsRecord(content) && Array.isArray(content.hotels) &&
    (content.transitInfo === null || typeof content.transitInfo === "string") &&
    (value.updatedAt instanceof Date ? Number.isFinite(value.updatedAt.getTime()) : typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt)))) return acknowledged();
}
export function declaredSuccess(value: unknown): unknown {
  if (owns(value, "success") && value.success === true) return acknowledged();
  if (settingsRecord(value) && value.ok === false) return value;
}
const bareSuccess = (value: unknown) => owns(value, "ok") && value.ok === true && Object.keys(value).length === 1;
export const trackingResult = (value: unknown): unknown => bareSuccess(value) ? acknowledged() : value;
export function deleteResult(value: unknown): unknown {
  if (!settingsRecord(value)) return;
  if (bareSuccess(value)) return acknowledged();
  if (own(value, "ok") && value.ok === false && own(value, "code") && value.code === "volunteer_records") return settingsRefusal('volunteer_records');
}
export function integrationResult(value: unknown, test = false): unknown {
  if (!owns(value, "success")) return;
  if (value.success === false && own(value, "code"))
    return value.code === 'provider_rejected' && test ? settingsRefusal('provider_rejected') : undefined;
  if (value.success === false && own(value, "error")) return { ok: false, error: value.error };
  if (value.success !== true) return;
  if (test) return value.skipped === undefined || value.skipped === false ? acknowledged() : undefined;
  const data = value.settings;
  if (own(value, "settings") && owns(data, "configured", "enabled", "triggers") &&
    typeof data.configured === "boolean" && typeof data.enabled === "boolean" && Array.isArray(data.triggers) && data.triggers.every(trigger => (NOTIFICATION_TRIGGERS as readonly unknown[]).includes(trigger)))
    return { ok: true, data: { configured: data.configured, enabled: data.enabled, triggers: data.triggers } };
}
