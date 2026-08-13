/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared env-value helpers for paid-promo channel configs.
 * Google / Meta / LinkedIn previously each inlined the same placeholder check.
 */

export type ChannelEnv = Readonly<Record<string, string | undefined>>;

export const PLACEHOLDER_ENV_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;
