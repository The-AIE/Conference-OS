/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Recordings-sync helper. Callers in ../index.ts own deployment configuration.
export function isValidTimeZone(timeZone: unknown): boolean;
export function wallClockToEpoch(
  wall: { y: number; mo: number; d: number; h: number; mi: number; s: number },
  timeZone: string
): number;
export function toOffsetIso(epochMs: number, timeZone: string): string;
