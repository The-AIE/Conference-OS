/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createRequire } from 'node:module';
import type * as Undici from 'undici';

// undici 8 initializes its own dispatcher by overwriting Node's shared legacy
// slot, which can silently disable an operator's EnvHttpProxyAgent. A static
// value import would run before this snapshot (ESM evaluation order), so load
// synchronously and restore the exact prior value before any fetch can run.
export const { Agent, Dispatcher1Wrapper } = (() => {
  const legacySlot = Symbol.for('undici.globalDispatcher.1');
  const previous = Reflect.get(globalThis, legacySlot);
  try {
    return createRequire(import.meta.url)('undici') as typeof Undici;
  } finally {
    // With no prior dispatcher, restore undefined so Node can initialize its
    // own on first use. Undici creates a non-configurable slot; do not delete it.
    Reflect.set(globalThis, legacySlot, previous);
  }
})();

export type Dispatcher1Wrapper = Undici.Dispatcher1Wrapper;
