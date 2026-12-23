/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Root-relative paths whose browser resolution cannot change authority or traverse directories. */
export function isAttendeeOrgLogoPath(value: string): boolean {
  if (!/^\/(?!\/)/.test(value) || /[\\\s\u0000-\u001f\u007f-\u009f]/u.test(value)) return false;
  try {
    const parsed = new URL(value, 'https://portable.invalid');
    // Lowercase extensions mirror the case-sensitive static middleware matcher.
    if (!/^\/[a-zA-Z0-9_./-]+\.(?:jpe?g|webp|png|gif|svg|ico)$/.test(parsed.pathname)) return false;
    if (/^\/(?:api|trpc)/.test(parsed.pathname)) return false;
    if (/^\/(?:events|organizer|sign-in|sign-up|sign-out|embed|_next)(?:[/.]|$)/.test(parsed.pathname)) return false;
    return parsed.origin === 'https://portable.invalid' && parsed.pathname + parsed.search + parsed.hash === value;
  } catch { return false; }
}
