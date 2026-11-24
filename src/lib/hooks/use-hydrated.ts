/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use client';

import { useSyncExternalStore } from 'react';

/** A subscribe function for values with no change events of their own. */
export const noopSubscribe = () => () => {};

/**
 * False on the server and during hydration, true after. Use it instead of
 * `useEffect(() => setHydrated(true), [])`.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
