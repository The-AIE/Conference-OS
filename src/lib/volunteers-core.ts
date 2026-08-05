/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure volunteer helpers (issue #29). No server imports — shared by
 * organizer actions, public sign-up, and unit tests.
 */

import { RECORDING_RELEASE_REQUIRED_MESSAGE } from '@/lib/recording-release-consent';

export type VolunteerSignupStatusValue =
  | 'SIGNED_UP'
  | 'CONFIRMED'
  | 'CANCELLED';

/** Statuses that still occupy a slot. */
export const ACTIVE_SIGNUP_STATUSES: readonly VolunteerSignupStatusValue[] = [
  'SIGNED_UP',
  'CONFIRMED',
] as const;

export function isActiveSignupStatus(
  status: string
): status is 'SIGNED_UP' | 'CONFIRMED' {
  return status === 'SIGNED_UP' || status === 'CONFIRMED';
}

export function countActiveSignups(
  statuses: readonly { status: string }[]
): number {
  return statuses.filter((s) => isActiveSignupStatus(s.status)).length;
}

/**
 * Human-readable fill summary. Open-ended needs (null slots) show only
 * the active count.
 */
export function formatSlotSummary(
  activeCount: number,
  slotsNeeded: number | null | undefined
): string {
  const active = Math.max(0, Math.floor(activeCount));
  if (slotsNeeded == null || !Number.isFinite(slotsNeeded)) {
    return active === 1 ? '1 signed up' : `${active} signed up`;
  }
  const slots = Math.max(0, Math.floor(slotsNeeded));
  return `${active} / ${slots} filled`;
}

/** True when slotsNeeded is set and active signups meet or exceed it. */
export function isNeedFull(
  activeCount: number,
  slotsNeeded: number | null | undefined
): boolean {
  if (slotsNeeded == null || !Number.isFinite(slotsNeeded)) return false;
  return Math.max(0, Math.floor(activeCount)) >= Math.max(0, Math.floor(slotsNeeded));
}

export interface VolunteerNeedInput {
  title: string;
  description?: string | null;
  slotsNeeded?: number | null;
  location?: string | null;
  startTime?: string | Date | null;
  endTime?: string | Date | null;
  displayOrder?: number;
  isPublished?: boolean;
}

export interface ParsedVolunteerNeed {
  title: string;
  description: string | null;
  slotsNeeded: number | null;
  location: string | null;
  startTime: Date | null;
  endTime: Date | null;
  displayOrder: number;
  isPublished: boolean;
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function emptyToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function parseOptionalDate(
  value: string | Date | null | undefined
): ParseResult<Date | null> {
  if (value == null || value === '') return { ok: true, value: null };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return { ok: false, error: 'Invalid date' };
    }
    return { ok: true, value: value };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: 'Invalid date' };
  }
  return { ok: true, value: date };
}

/** Validate and normalize organizer need create/update input. */
export function parseVolunteerNeedInput(
  input: VolunteerNeedInput
): ParseResult<ParsedVolunteerNeed> {
  const title = (input.title ?? '').trim();
  if (!title) return { ok: false, error: 'Title is required' };
  if (title.length > 200) {
    return { ok: false, error: 'Title must be 200 characters or fewer' };
  }

  const description = emptyToNull(input.description ?? null);
  if (description && description.length > 5_000) {
    return { ok: false, error: 'Description must be 5,000 characters or fewer' };
  }

  const location = emptyToNull(input.location ?? null);
  if (location && location.length > 300) {
    return { ok: false, error: 'Location must be 300 characters or fewer' };
  }

  let slotsNeeded: number | null = null;
  if (input.slotsNeeded != null) {
    const n = Number(input.slotsNeeded);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
      return { ok: false, error: 'Slots needed must be a positive whole number' };
    }
    if (n > 10_000) {
      return { ok: false, error: 'Slots needed is too large' };
    }
    slotsNeeded = n;
  }

  const start = parseOptionalDate(input.startTime ?? null);
  if (!start.ok) return { ok: false, error: 'Start time is invalid' };
  const end = parseOptionalDate(input.endTime ?? null);
  if (!end.ok) return { ok: false, error: 'End time is invalid' };

  if (start.value && end.value && end.value.getTime() < start.value.getTime()) {
    return { ok: false, error: 'End time must be on or after start time' };
  }

  let displayOrder = 0;
  if (input.displayOrder != null) {
    if (
      !Number.isFinite(input.displayOrder) ||
      !Number.isInteger(input.displayOrder) ||
      input.displayOrder < 0
    ) {
      return { ok: false, error: 'Display order must be zero or greater' };
    }
    displayOrder = input.displayOrder;
  }

  return {
    ok: true,
    value: {
      title,
      description,
      slotsNeeded,
      location,
      startTime: start.value,
      endTime: end.value,
      displayOrder,
      isPublished: input.isPublished !== false,
    },
  };
}

export interface VolunteerSignupInput {
  needId: string;
  name: string;
  email: string;
  phone?: string | null;
  notes?: string | null;
  /** #795: required recording/photo release at volunteer commitment. */
  recordingRelease?: boolean;
}

export interface ParsedVolunteerSignup {
  needId: string;
  name: string;
  email: string;
  phone: string | null;
  notes: string | null;
  recordingRelease: true;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validate public volunteer sign-up form fields (needId + contact + release). */
export function parseVolunteerSignupInput(
  input: VolunteerSignupInput
): ParseResult<ParsedVolunteerSignup> {
  const needId = (input.needId ?? '').trim();
  if (!needId) return { ok: false, error: 'Choose a volunteer need' };

  const name = (input.name ?? '').trim();
  if (name.length < 2) {
    return { ok: false, error: 'Name must be at least 2 characters' };
  }
  if (name.length > 200) {
    return { ok: false, error: 'Name must be 200 characters or fewer' };
  }

  const email = (input.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 320) {
    return { ok: false, error: 'Please enter a valid email address' };
  }

  const phone = emptyToNull(input.phone ?? null);
  if (phone && phone.length > 40) {
    return { ok: false, error: 'Phone number is too long' };
  }

  const notes = emptyToNull(input.notes ?? null);
  if (notes && notes.length > 2_000) {
    return { ok: false, error: 'Notes must be 2,000 characters or fewer' };
  }

  if (input.recordingRelease !== true) {
    return { ok: false, error: RECORDING_RELEASE_REQUIRED_MESSAGE };
  }

  return {
    ok: true,
    value: { needId, name, email, phone, notes, recordingRelease: true },
  };
}

/** Format a Date for datetime-local inputs (local wall clock). */
export function toDateTimeLocalValue(
  value: Date | string | null | undefined
): string {
  if (value == null || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}
