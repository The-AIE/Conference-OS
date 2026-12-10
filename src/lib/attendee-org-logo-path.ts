/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Root-relative paths whose browser resolution cannot change authority or traverse directories. */
export function isAttendeeOrgLogoPath(value: string): boolean {
  if (!/^\/(?!\/)/.test(value) || /[\\\s\u0000-\u001f\u007f-\u009f]/u.test(value)) return false;
  try {
    const parsed = new URL(value, 'https://portable.invalid');
    return parsed.origin === 'https://portable.invalid' && parsed.pathname + parsed.search + parsed.hash === value;
  } catch { return false; }
}
