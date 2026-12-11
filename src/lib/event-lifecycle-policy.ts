/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Volunteer program, profile, waiver, and grant rows use onDelete: Restrict.
 * A saved config alone is enough. Disabling the program does not lift this.
 */
export const VOLUNTEER_RECORDS_BLOCK_DELETE =
  "This event cannot be deleted because volunteer program records are preserved. A saved program, profile, waiver version, acceptance, or benefit grant stays with the event. Disabling applications does not remove those records.";
