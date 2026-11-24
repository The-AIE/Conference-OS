/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use client';

import { useState, type Dispatch, type SetStateAction } from 'react';

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

/**
 * Local state that is recomputed with `compute()` whenever any of `deps`
 * changes (compared with Object.is), for example a form that re-seeds when
 * the record being edited changes. Local edits stick until the next change.
 *
 * This replaces `useEffect(() => setState(compute()), deps)`: the reset
 * happens during render, as React recommends for adjusting state when a prop
 * changes, so the stale value never paints and no extra effect pass runs.
 * Deps must be stable values (props, state, or memoized values); a dep
 * rebuilt on every render would reset the state on every render.
 */
export function useResettableState<T>(
  compute: () => T,
  deps: readonly unknown[],
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState(compute);
  const [seenDeps, setSeenDeps] = useState(deps);
  if (!sameDeps(seenDeps, deps)) {
    const next = compute();
    setSeenDeps(deps);
    // Wrapped so a function-valued T is stored, not called as an updater.
    setState(() => next);
    return [next, setState];
  }
  return [state, setState];
}

/**
 * Local state seeded from a prop that resets whenever the prop changes, for
 * example rows the server re-sends after router.refresh(). Pass `resetKey` to
 * also reset when something else changes, such as the record being edited.
 * Replaces `useEffect(() => setState(prop), [prop])`; see useResettableState.
 */
export function useSyncedState<T>(
  source: T,
  resetKey?: unknown,
): [T, Dispatch<SetStateAction<T>>] {
  return useResettableState(() => source, [source, resetKey]);
}
