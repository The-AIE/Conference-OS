/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isNextControlFlowError } from "@/lib/next-control-flow";
import { isErrorCode, actionFailure, type ActionResult } from "@/lib/errors";
export type SettingsData = null | boolean | string | number | SettingsData[] | { [key: string]: SettingsData };
export type SettingsActionResult<T extends SettingsData> = ActionResult<T>;
export const SETTINGS_UNCERTAIN =
  "Save could not be confirmed. Your changes may or may not have been saved; check the current value before retrying.";
export const AI_PLACEHOLDER_ERROR =
  "Support email looks like a placeholder (example.com / .example / demo@…). Use a real address or leave blank.";
/** Data properties only: never execute a getter on an untrusted result. */
export function settingsRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(property => "value" in property);
}
export function serializableSettingsData(value: unknown, seen = new Set<unknown>()): value is SettingsData {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value) && Object.getPrototypeOf(value) !== Array.prototype) return false;
  if (seen.has(value) || (!Array.isArray(value) && !settingsRecord(value))) return false;
  seen.add(value);
  const valid = Object.values(Object.getOwnPropertyDescriptors(value)).every(property =>
    !property.enumerable || ("value" in property && serializableSettingsData(property.value, seen)));
  seen.delete(value);
  return valid;
}
/** Allowlisted diagnostics only: never copy messages, stacks, URLs or subject data. */
export function settingsErrorContext(error: unknown) {
  try {
    const kind = error instanceof TypeError ? 'TypeError' : error instanceof RangeError ? 'RangeError' : error instanceof Error ? 'Error' : 'unknown';
    const errorCode = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    return { kind, ...(typeof errorCode === 'string' && (isErrorCode(errorCode) || ['P1001', 'P2002', 'P2003', 'P2025', 'P2034'].includes(errorCode)) ? { errorCode } : {}) };
  } catch { return { kind: 'unreadable' }; }
}

/** Only call at the persistence boundary: these Prisma refusals prove no write committed. */
export function settingsWriteFailure(error: unknown) {
  if (isNextControlFlowError(error)) throw error;
  const code = settingsErrorContext(error).errorCode;
  if (code === 'P2025') return actionFailure('ERR_API_002');
  if (code === 'P2002' || code === 'P2003') return actionFailure('ERR_API_006');
  throw error;
}
