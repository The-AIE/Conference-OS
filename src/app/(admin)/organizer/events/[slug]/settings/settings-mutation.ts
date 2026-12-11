"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getErrorDefinition, isErrorCode } from "@/lib/errors";
import {
  SETTINGS_UNCERTAIN,
  serializableSettingsData,
  settingsRecord,
  type SettingsData,
} from "./action-result";

type ResultOptions = { success: string; safeErrors?: readonly string[] };

/** The only toast classifier. Adapters supply data, never toast or retry. */
export function handleSettingsActionResult(
  result: unknown,
  options: ResultOptions,
): result is { ok: true; data: SettingsData } {
  let message = SETTINGS_UNCERTAIN;
  try {
    if (settingsRecord(result) && Object.hasOwn(result, "ok")) {
      if (
        result.ok === true &&
        Object.hasOwn(result, "data") &&
        serializableSettingsData(result.data)
      ) {
        toast.success(options.success);
        return true;
      }
      if (
        result.ok === false &&
        Object.hasOwn(result, "error") &&
        typeof result.error === "string"
      ) {
        if (Object.hasOwn(result, "code")) {
          if (
            typeof result.code === "string" &&
            isErrorCode(result.code) &&
            result.error === getErrorDefinition(result.code).message
          )
            message = result.error;
        } else if (
          result.error === SETTINGS_UNCERTAIN ||
          options.safeErrors?.includes(result.error)
        )
          message = result.error;
      }
    }
  } catch {
    /* An unreadable result cannot confirm the save. */
  }
  toast.error(message);
  return false;
}

/** Check the submitted draft before clearing fields or applying normalized values. */
export function useSettingsSnapshot(value: unknown) {
  const snapshot = JSON.stringify(value);
  const current = useRef(snapshot);
  useLayoutEffect(() => {
    current.current = snapshot;
  }, [snapshot]);
  return () => current.current === snapshot;
}

export function useSettingsMutation() {
  const lock = useRef(false);
  const [pendingAction, setPending] = useState<string | null>(null);
  async function run<T extends SettingsData = null>(
    action: () => Promise<unknown>,
    options: ResultOptions & {
      action?: string;
      adapt?: (value: unknown) => unknown;
      onSuccess?: (data: T) => void;
    },
  ) {
    if (lock.current) return false;
    lock.current = true;
    setPending(options.action ?? "save");
    try {
      let result: unknown;
      try {
        const value = await action();
        result = options.adapt ? options.adapt(value) : value;
      } catch {
        /* Rejection can occur after commit; do not retry or expose its text. */
      }
      if (!handleSettingsActionResult(result, options)) return false;
      options.onSuccess?.(result.data as T);
      return true;
    } finally {
      lock.current = false;
      setPending(null);
    }
  }
  return { pending: pendingAction !== null, pendingAction, run, locked: () => lock.current };
}
