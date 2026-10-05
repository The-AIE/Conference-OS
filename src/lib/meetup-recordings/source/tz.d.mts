/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/tz.d.mts @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
export function isValidTimeZone(timeZone: unknown): boolean;
export function wallClockToEpoch(
  wall: { y: number; mo: number; d: number; h: number; mi: number; s: number },
  timeZone: string
): number;
export function toOffsetIso(epochMs: number, timeZone: string): string;
