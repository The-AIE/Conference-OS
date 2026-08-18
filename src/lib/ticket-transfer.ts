/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createHash, randomBytes } from 'node:crypto';

export const TRANSFER_LINK_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export const TRANSFER_LINK_COOLDOWN_MS = 60 * 1000;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface TransferIdentityInput {
  firstName: string;
  lastName: string;
  email: string;
}

export interface TransferAvailabilityInput {
  transfersEnabled: boolean;
  cutoffAt: Date | null;
  status: string;
  checkInAt: Date | null;
  now?: Date;
}

export function hashTransferToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isTransferTokenShape(token: string): boolean {
  return TOKEN.test(token);
}

/**
 * Inclusive deadline: `now === deadline` is still inside the window.
 *
 * The cutoff instant is the last millisecond of the advertised day
 * (23:59:59.999 event-local). Copy promises transfers "through" that date,
 * so that millisecond is inside the window, not past it (#1129). Availability,
 * token issue lifetime, and token-expiry checks must share this predicate
 * so a link issued at the cutoff is not already expired.
 */
export function isTransferDeadlineOpen(deadline: Date, now: Date): boolean {
  return now.getTime() <= deadline.getTime();
}

/** Token is live at `now` when `expiresAt` is set and `now` is on or before it. */
export function isTransferTokenUnexpired(
  expiresAt: Date | null | undefined,
  now: Date,
): boolean {
  if (!expiresAt) return false;
  return isTransferDeadlineOpen(expiresAt, now);
}

export function issueTransferToken(cutoffAt: Date, now = new Date()) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(
    Math.min(cutoffAt.getTime(), now.getTime() + TRANSFER_LINK_LIFETIME_MS),
  );
  return { token, tokenHash: hashTransferToken(token), expiresAt };
}

export function validateTransferIdentity(
  input: TransferIdentityInput,
): { value?: TransferIdentityInput; error?: string } {
  const value = {
    firstName: input.firstName?.trim(),
    lastName: input.lastName?.trim(),
    email: input.email?.trim().toLowerCase(),
  };
  if (
    !value.firstName ||
    !value.lastName ||
    value.firstName.length > 100 ||
    value.lastName.length > 100 ||
    value.email.length > 320 ||
    !EMAIL.test(value.email)
  ) {
    return { error: 'Enter a valid attendee name and email address' };
  }
  return { value };
}

export function transferUnavailableReason({
  transfersEnabled,
  cutoffAt,
  status,
  checkInAt,
  now = new Date(),
}: TransferAvailabilityInput): string | null {
  if (!transfersEnabled) return 'Ticket transfers are not enabled for this event';
  if (!cutoffAt) return 'The organizer has not set a transfer deadline';
  if (!isTransferDeadlineOpen(cutoffAt, now)) {
    return 'The ticket transfer deadline has passed';
  }
  if (checkInAt || status === 'CHECKED_IN') return 'Checked-in tickets cannot be transferred';
  if (status !== 'CONFIRMED') return 'Only confirmed tickets can be transferred';
  return null;
}

export function auditFingerprint(value: string): string {
  return hashTransferToken(value.trim().toLowerCase());
}

export function escapeEmailHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
