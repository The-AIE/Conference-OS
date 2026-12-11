"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useLayoutEffect, useRef, useState } from "react";
import { isNextControlFlowError } from "@/lib/next-control-flow";
import { captureClientError } from "@/lib/client-errors";
import { toast } from "sonner";
import { actionFailure, getErrorDefinition, isErrorCode } from "@/lib/errors";
import { SETTINGS_UNCERTAIN, settingsErrorContext, serializableSettingsData, settingsRecord, type SettingsData } from "./action-result";
type Section = "branding" | "cfp-config" | "tickets" | "policies" | "tracking" | "convince-your-boss" | "ai-agent" | "travel" | "slack-integration" | "discord-integration" | "danger-zone" | "venue-and-rooms";
type ResultOptions = { section?: Section; action?: "save" | "test" | "publish" | "create" | "delete"; caught?: unknown; success: string | (() => string); safeErrors?: readonly string[]; onRefusal?: (message: string) => void };
/** The only toast classifier. Adapters supply data, never toast or retry. */
export function handleSettingsActionResult(result: unknown, options: ResultOptions): result is { ok: true; data: SettingsData } {
  const fallback = options.action === "delete" ? "Deletion could not be confirmed. Check whether the item still exists before retrying." : options.action === "test" ? "Connection test could not be confirmed. Check the integration before trying again." : SETTINGS_UNCERTAIN;
  let message = fallback, recognized = false;
  try {
    if (settingsRecord(result) && Object.hasOwn(result, "ok")) {
      if (result.ok === true && Object.hasOwn(result, "data") && serializableSettingsData(result.data)) {
        toast.success(typeof options.success === "function" ? options.success() : options.success); return true;
      }
      if (result.ok === false && Object.hasOwn(result, "error") && typeof result.error === "string") {
        if (Object.hasOwn(result, "code")) {
          if (typeof result.code === "string" && isErrorCode(result.code)) { message = getErrorDefinition(result.code).message; recognized = true; }
        } else if (options.safeErrors?.includes(result.error)) { message = result.error; recognized = true; }
      }
    }
  } catch (error) { options = { ...options, caught: error }; }
  if (!recognized) captureClientError({ code: "ERR_CLI_002", source: `settings:${options.section ?? "unknown"}:${options.action ?? "save"}`, message, context: settingsErrorContext(options.caught) });
  if (recognized && options.onRefusal) options.onRefusal(message);
  else toast.error(message);
  return false;
}
/** Check the submitted draft before clearing fields or applying normalized values. */
export function useSettingsSnapshot(value: unknown) {
  const snapshot = JSON.stringify(value);
  const current = useRef(snapshot);
  useLayoutEffect(() => { current.current = snapshot; }, [snapshot]);
  return () => current.current === snapshot;
}
export function useSettingsMutation(section: Section) {
  const lock = useRef(false);
  const [pendingAction, setPending] = useState<string | null>(null);
  async function run<T extends SettingsData = null>(
    action: () => Promise<unknown>,
    options: ResultOptions & { adapt?: (value: unknown) => unknown; onSuccess?: (data: T) => void },
  ) {
    if (lock.current) return false;
    lock.current = true; setPending(options.action ?? "save");
    try {
      let result: unknown, caught: unknown;
      try {
        if (typeof navigator !== "undefined" && navigator.onLine === false && options.action !== "delete" && options.action !== "test") {
          result = actionFailure('ERR_API_007');
        } else {
          const value = await action();
          result = options.adapt ? options.adapt(value) : value;
        }
      } catch (error) {
        if (isNextControlFlowError(error)) throw error;
        caught = error; // A rejection may follow commit; capture only safe diagnostics.
      }
      if (!handleSettingsActionResult(result, { ...options, section, caught })) return false;
      options.onSuccess?.(result.data as T); return true;
    } finally {
      lock.current = false; setPending(null);
    }
  }
  return { pending: pendingAction !== null, pendingAction, run, locked: () => lock.current };
}
