/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { safeEmailFromName } from '@/lib/broadcasts';
import { resolveDefaultFrom } from '@/lib/resend';

/** One mailbox, no header-breaking characters. Deliberately strict. */
const ADDRESS_PATTERN = /^[^\s<>"',;:\\@]+@[^\s<>"',;:\\@]+\.[^\s<>"',;:\\@]+$/;

function cleanAddress(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320) return undefined;
  return ADDRESS_PATTERN.test(trimmed) ? trimmed : undefined;
}

/** Split `Name <addr>` or a bare address into its parts. */
function parseFrom(value: string): { name?: string; address?: string } {
  const trimmed = value.trim();
  const angled = /^(.*)<([^<>]*)>\s*$/.exec(trimmed);
  if (!angled) return { address: cleanAddress(trimmed) };
  const name = safeEmailFromName(angled[1] ?? '');
  return { name: name || undefined, address: cleanAddress(angled[2]) };
}

/**
 * From header for organizer broadcasts and their test sends.
 *
 * Address: the event's Resend integration `fromEmail`, else the address in the
 * deployment default (`RESEND_FROM_EMAIL`, else the code default).
 * Display name: the integration `fromName`, else the event name, else the
 * deployment default's own name.
 *
 * An unusable integration address falls through to the deployment default, and
 * an unusable deployment default is returned unchanged so the provider reports
 * the misconfiguration instead of this function inventing a sender.
 */
export function resolveBroadcastFrom(
  eventName: string | null | undefined,
  resendConfig?: Record<string, string> | null
): string {
  const fallback = resolveDefaultFrom();
  const parsedFallback = parseFrom(fallback);

  const address = cleanAddress(resendConfig?.fromEmail) ?? parsedFallback.address;
  if (!address) return fallback;

  const name =
    safeEmailFromName(resendConfig?.fromName ?? '') ||
    safeEmailFromName(eventName ?? '') ||
    parsedFallback.name;

  return name ? `"${name}" <${address}>` : address;
}
