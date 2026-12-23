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
const stillSnapshot = () => true;
function snapshot() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  query ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return query.matches;
}
function subscribe(listener: () => void) {
  snapshot();
  if (!listeners.size) {
    if (query?.addEventListener) query.addEventListener("change", notify);
    else query?.addListener(notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      if (query?.removeEventListener) query.removeEventListener("change", notify);
      else query?.removeListener(notify);
      query = undefined;
    }
  };
}

// Server and first hydration render agree; React then reconciles the preference.
export function useReducedMotion(stillOnServer = false) {
  return useSyncExternalStore(subscribe, stillOnServer && (typeof window === "undefined" || !window.matchMedia) ? stillSnapshot : snapshot, stillOnServer ? stillSnapshot : serverSnapshot);
}
