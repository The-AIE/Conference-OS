/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ticket audience roles (#48). Mirrors Prisma `TicketRoleKind`.
 * Used by organizer ticket forms, broadcast audience UI, and reply-to routing.
 */

export const TICKET_ROLE_KINDS = [
  'ATTENDEE',
  'VENDOR',
  'VOLUNTEER',
  'SPEAKER_GUEST',
] as const;

export type TicketRoleKind = (typeof TICKET_ROLE_KINDS)[number];

export const TICKET_ROLE_LABELS: Readonly<Record<TicketRoleKind, string>> = {
  ATTENDEE: 'Attendee',
  VENDOR: 'Vendor',
  VOLUNTEER: 'Volunteer',
  SPEAKER_GUEST: 'Speaker Guest',
};

export function isTicketRoleKind(value: unknown): value is TicketRoleKind {
  return (
    typeof value === 'string' &&
    (TICKET_ROLE_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Normalize a roleKind string (or null/undefined) to a TicketRoleKind.
 * Unknown values fall back to ATTENDEE.
 */
export function normalizeTicketRoleKind(
  value: unknown,
  fallback: TicketRoleKind = 'ATTENDEE'
): TicketRoleKind {
  return isTicketRoleKind(value) ? value : fallback;
}

/**
 * Keep legacy `isVendor` in sync with `roleKind`.
 * VENDOR ⇒ isVendor true; every other role ⇒ false.
 * When roleKind is omitted, derive role from the legacy isVendor flag so older
 * callers (and vendor-class filters) keep working.
 */
export function resolveTicketRoleFields(input: {
  roleKind?: unknown;
  isVendor?: boolean | null;
}): { roleKind: TicketRoleKind; isVendor: boolean } {
  if (isTicketRoleKind(input.roleKind)) {
    return {
      roleKind: input.roleKind,
      isVendor: input.roleKind === 'VENDOR',
    };
  }
  if (input.isVendor === true) {
    return { roleKind: 'VENDOR', isVendor: true };
  }
  return { roleKind: 'ATTENDEE', isVendor: false };
}

/** Short badge label for audience / inventory UIs. */
export function ticketRoleBadgeLabel(roleKind: unknown): string | null {
  if (!isTicketRoleKind(roleKind) || roleKind === 'ATTENDEE') return null;
  return TICKET_ROLE_LABELS[roleKind];
}
