/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
