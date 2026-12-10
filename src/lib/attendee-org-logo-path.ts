/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Exact portable org-mark shape shared by the attendee form and its save boundary. */
export function isAttendeeOrgMarkPath(value: string): boolean {
  return /^\/org-marks\/[^/?#\\\s]+\.[sS][vV][gG](?:[?#][^\\\s]*)?$/.test(value) &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}
