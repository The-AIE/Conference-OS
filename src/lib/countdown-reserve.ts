/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2292: server parents call this to decide CountdownTimer's `reserveSpace`.
 * True while the event's start is still ahead at render time. Lives outside
 * the 'use client' countdown module so server components can call it.
 */
export function hasNotStarted(startDate: Date | string, now: number = Date.now()): boolean {
  return new Date(startDate).getTime() > now;
}
