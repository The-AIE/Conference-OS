/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP OAuth lifetimes, in one place so the token endpoint and the MCP access
 * admin page cannot disagree. No Prisma, safe to import anywhere.
 *
 * There is no refresh token yet, so the access-token lifetime is also how
 * often a connected client has to sign in again. An install can lengthen it
 * with MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS; the bounds below keep a typo from
 * minting week-long-by-accident or never-expiring credentials.
 */

/** Authorization codes live 10 minutes (OAuth 2.1 guidance: short-lived). */
export const MCP_OAUTH_CODE_TTL_MS = 10 * 60 * 1000;

/** Default access-token (cos_ key) lifetime: 24 hours. */
export const MCP_OAUTH_ACCESS_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/** Env override, in hours. Unset, blank or unparseable means the default. */
export const MCP_OAUTH_ACCESS_TOKEN_TTL_ENV = "MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS";
export const MCP_OAUTH_ACCESS_TOKEN_TTL_MIN_HOURS = 1;
/** 30 days. A leaked token is valid this long, so the ceiling is deliberate. */
export const MCP_OAUTH_ACCESS_TOKEN_TTL_MAX_HOURS = 720;

/**
 * Effective access-token lifetime in ms. A valid number is clamped into
 * [MIN, MAX] hours; anything else falls back to the default, never to zero or
 * to "no expiry".
 */
export function resolveAccessTokenTtlMs(raw: string | undefined): number {
  // Plain decimal only: Number() would also accept "0x10", "1e3" and "Infinity".
  if (raw === undefined || !/^\s*\d+(\.\d+)?\s*$/.test(raw)) {
    return MCP_OAUTH_ACCESS_TOKEN_TTL_MS;
  }
  const hours = Number(raw);
  if (!Number.isFinite(hours)) return MCP_OAUTH_ACCESS_TOKEN_TTL_MS;
  const clamped = Math.min(
    MCP_OAUTH_ACCESS_TOKEN_TTL_MAX_HOURS,
    Math.max(MCP_OAUTH_ACCESS_TOKEN_TTL_MIN_HOURS, hours)
  );
  return Math.round(clamped * 60 * 60 * 1000);
}

/** The lifetime this install is running with right now. */
export function mcpOAuthAccessTokenTtlMs(): number {
  return resolveAccessTokenTtlMs(process.env[MCP_OAUTH_ACCESS_TOKEN_TTL_ENV]);
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function unit(n: number, label: string): string {
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

/** "10 minutes", "24 hours", "7 days" — the largest whole unit. */
export function formatDuration(ms: number): string {
  if (ms > DAY_MS && ms % DAY_MS === 0) return unit(ms / DAY_MS, "day");
  if (ms >= HOUR_MS && ms % HOUR_MS === 0) return unit(ms / HOUR_MS, "hour");
  if (ms >= MINUTE_MS && ms % MINUTE_MS === 0) {
    return unit(ms / MINUTE_MS, "minute");
  }
  return unit(Math.round(ms / 1000), "second");
}

/** "3 hours left", "42 minutes left", "less than a minute left". */
export function formatTimeLeft(ms: number): string {
  if (ms <= 0) return "expired";
  if (ms < MINUTE_MS) return "less than a minute left";
  const hours = Math.floor(ms / HOUR_MS);
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  if (hours >= 24) return `${unit(Math.floor(hours / 24), "day")} left`;
  if (hours >= 1) return `${unit(hours, "hour")} ${unit(minutes, "minute")} left`;
  return `${unit(minutes, "minute")} left`;
}
