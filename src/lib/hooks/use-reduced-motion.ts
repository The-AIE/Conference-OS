"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let query: MediaQueryList | undefined;
const notify = () => listeners.forEach((listener) => listener());
const serverSnapshot = () => false;
function snapshot() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  query ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return query.matches;
}
function subscribe(listener: () => void) {
  snapshot();
  if (!listeners.size) query?.addEventListener("change", notify);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      query?.removeEventListener("change", notify);
      query = undefined;
    }
  };
}

// Server and first hydration render agree; React then reconciles the preference.
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
