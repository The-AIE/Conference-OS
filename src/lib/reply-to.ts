/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  isTicketRoleKind,
  normalizeTicketRoleKind,
  type TicketRoleKind,
} from '@/lib/ticket-role';

/**
 * Per-role reply-to mapping for outbound email (#48).
 *
 * Resolution order for a given roleKind:
 *  1. Explicit `config.byRole[roleKind]` (event integration / caller)
 *  2. Role-specific env: RESEND_REPLY_TO_<ROLE>
 *  3. `config.defaultReplyTo` (event Resend `replyTo`)
 *  4. RESEND_REPLY_TO env default
 *  5. undefined — caller omits reply-to
 */

export type RoleReplyToConfig = {
  /** Fallback when no role-specific mapping is set (event Resend replyTo). */
  defaultReplyTo?: string | null;
  /** Per-role overrides from event integration config or tests. */
  byRole?: Partial<Record<TicketRoleKind, string | null | undefined>>;
};

const ENV_KEYS: Readonly<Record<TicketRoleKind, string>> = {
  ATTENDEE: 'RESEND_REPLY_TO_ATTENDEE',
  VENDOR: 'RESEND_REPLY_TO_VENDOR',
  VOLUNTEER: 'RESEND_REPLY_TO_VOLUNTEER',
  SPEAKER_GUEST: 'RESEND_REPLY_TO_SPEAKER_GUEST',
};

/** Config keys stored on EventIntegration.config for Resend. */
export const REPLY_TO_CONFIG_KEYS: Readonly<
  Record<TicketRoleKind, string>
> = {
  ATTENDEE: 'replyTo',
  VENDOR: 'replyToVendor',
  VOLUNTEER: 'replyToVolunteer',
  SPEAKER_GUEST: 'replyToSpeakerGuest',
};

function trimEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function envReplyTo(roleKind: TicketRoleKind): string | undefined {
  return trimEmail(process.env[ENV_KEYS[roleKind]]);
}

function defaultEnvReplyTo(): string | undefined {
  return trimEmail(process.env.RESEND_REPLY_TO);
}

/**
 * Resolve the reply-to address for a ticket role.
 * Always falls back gracefully when mappings are missing.
 */
export function resolveReplyTo(
  roleKind: unknown,
  config?: RoleReplyToConfig | null
): string | undefined {
  const role = normalizeTicketRoleKind(roleKind);

  const fromConfig = trimEmail(config?.byRole?.[role]);
  if (fromConfig) return fromConfig;

  const fromEnv = envReplyTo(role);
  if (fromEnv) return fromEnv;

  const defaultReply = trimEmail(config?.defaultReplyTo);
  if (defaultReply) return defaultReply;

  return defaultEnvReplyTo();
}

/**
 * Build a RoleReplyToConfig from a Resend EventIntegration.config map
 * (and optional env already handled inside resolveReplyTo).
 */
export function roleReplyToConfigFromIntegration(
  stored: Record<string, string> | null | undefined
): RoleReplyToConfig {
  const map = stored ?? {};
  const byRole: Partial<Record<TicketRoleKind, string | null | undefined>> = {};
  for (const role of Object.keys(REPLY_TO_CONFIG_KEYS) as TicketRoleKind[]) {
    const key = REPLY_TO_CONFIG_KEYS[role];
    // ATTENDEE uses the shared replyTo field as both default and attendee mapping.
    if (role === 'ATTENDEE') continue;
    const value = trimEmail(map[key]);
    if (value) byRole[role] = value;
  }
  const defaultReplyTo = trimEmail(map.replyTo) ?? null;
  return { defaultReplyTo, byRole };
}

/**
 * Convenience: resolve reply-to from an integration config map + roleKind.
 */
export function resolveReplyToFromIntegration(
  roleKind: unknown,
  stored: Record<string, string> | null | undefined
): string | undefined {
  return resolveReplyTo(roleKind, roleReplyToConfigFromIntegration(stored));
}

export function isKnownTicketRoleForReplyTo(value: unknown): boolean {
  return isTicketRoleKind(value);
}
