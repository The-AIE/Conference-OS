/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared env-value helpers for paid-promo channel configs.
 * Google / Meta / LinkedIn previously each inlined the same placeholder check.
 */

export type ChannelEnv = Readonly<Record<string, string | undefined>>;

export const PLACEHOLDER_ENV_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;
