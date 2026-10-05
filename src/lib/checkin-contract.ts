/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export type CheckInResultStatus =
  | 'checked_in'
  | 'already_checked_in'
  | 'conflict'
  | 'not_found'
  | 'invalid';

export const MAX_CHECK_IN_BATCH_SIZE = 50;

export interface CheckInScanInput {
  clientScanId: string;
  scannedAt: string;
  qrCode?: string;
  registrationId?: string;
}

export interface CheckInAttendee {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatarUrl: string | null;
  ticketTypeName: string;
  status: string;
  checkInAt: string;
}

export interface CheckInScanResult {
  clientScanId: string;
  status: CheckInResultStatus;
  message: string;
  code?:
    | 'INVALID_SCAN'
    | 'REGISTRATION_NOT_FOUND'
    | 'REGISTRATION_CANCELLED'
    | 'REGISTRATION_DISPUTED'
    | 'REGISTRATION_NOT_CONFIRMED';
  attendee?: CheckInAttendee;
}
