/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { useSyncExternalStore } from "react";
import {
  readMarketingConsent,
  readMarketingPromptReopened,
  subscribeMarketingConsent,
  type MarketingConsent,
} from "@/lib/marketing-consent";

/** null on the server, during hydration, and until the visitor chooses. */
export function useMarketingConsent(): MarketingConsent | null {
  return useSyncExternalStore(
    subscribeMarketingConsent,
    readMarketingConsent,
    () => null,
  );
}

/** True after the footer control asked to show the prompt again. */
export function useMarketingPromptReopened(): boolean {
  return useSyncExternalStore(
    subscribeMarketingConsent,
    readMarketingPromptReopened,
    () => false,
  );
}

const noopSubscribe = () => () => {};

/** False on the server and during hydration, true afterwards. */
export function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
