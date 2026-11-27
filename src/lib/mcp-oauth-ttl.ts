/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP OAuth lifetimes, in one place so the token endpoint and the MCP access
 * admin page cannot disagree. No Prisma, safe to import anywhere.
 *
 * There is no refresh token yet, so the access-token lifetime is also how
 * often a connected client has to sign in again. Resolution order (#24): the
 * site setting on Administration → MCP admin access, then
 * MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS, then the default. The bounds keep a typo
 * from minting zero-length or never-expiring credentials. Long lifetimes are
 * bounded by the per-call access check in mcp-connector-access.ts, which
 * stops a token within a minute of its person losing MCP access.
 */

/** Authorization codes live 10 minutes (OAuth 2.1 guidance: short-lived). */
export const MCP_OAUTH_CODE_TTL_MS = 10 * 60 * 1000;

/** Default access-token (cos_ key) lifetime: 365 days (#24). */
export const MCP_OAUTH_ACCESS_TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/** Env override, in hours. Unset, blank or unparseable means the default. */
export const MCP_OAUTH_ACCESS_TOKEN_TTL_ENV = "MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS";
export const MCP_OAUTH_ACCESS_TOKEN_TTL_MIN_HOURS = 1;
/**
 * 365 days (#24). A leaked token is valid this long unless its person loses
 * MCP access or an admin signs them out, so the ceiling is deliberate.
 */
export const MCP_OAUTH_ACCESS_TOKEN_TTL_MAX_HOURS = 8760;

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

/** The lifetime from the environment alone (no site setting). */
export function mcpOAuthAccessTokenTtlMs(): number {
  return resolveAccessTokenTtlMs(process.env[MCP_OAUTH_ACCESS_TOKEN_TTL_ENV]);
}

/** Bounds of the MCP access page setting as an organizer sees it, in days (#24). */
export const MCP_SIGN_IN_LIFETIME_MIN_DAYS = 1;
export const MCP_SIGN_IN_LIFETIME_MAX_DAYS = 365;

/** Where the effective lifetime came from, shown on the admin page. */
export type AccessTokenTtlSource = "setting" | "environment" | "default";

/** True for a whole number of hours inside [MIN, MAX]: what the setting stores. */
export function isValidTtlSettingHours(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MCP_OAUTH_ACCESS_TOKEN_TTL_MIN_HOURS &&
    value <= MCP_OAUTH_ACCESS_TOKEN_TTL_MAX_HOURS
  );
}

/**
 * Effective lifetime and its source (#24): a valid site setting wins, then a
 * parseable environment value (clamped like resolveAccessTokenTtlMs), then
 * the default. An out-of-range stored setting is ignored, never clamped, so
 * a bad row cannot silently mint year-long tokens.
 */
export function effectiveAccessTokenTtl(
  settingHours: number | null | undefined,
  envRaw: string | undefined
): { ms: number; source: AccessTokenTtlSource } {
  if (isValidTtlSettingHours(settingHours)) {
    return { ms: settingHours * 60 * 60 * 1000, source: "setting" };
  }
  if (envRaw !== undefined && /^\s*\d+(\.\d+)?\s*$/.test(envRaw)) {
    return { ms: resolveAccessTokenTtlMs(envRaw), source: "environment" };
  }
  return { ms: MCP_OAUTH_ACCESS_TOKEN_TTL_MS, source: "default" };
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
