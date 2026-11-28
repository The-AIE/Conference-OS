/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Let server parents reserve countdown space only while the start is in the future. Keep this
 * helper outside the client module so server rendering can use it.
 */
export function hasNotStarted(startDate: Date | string, now: number = Date.now()): boolean {
  return new Date(startDate).getTime() > now;
}
