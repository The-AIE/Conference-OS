/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * "Nov 24, 2026, 3:04 PM UTC": an explicit locale and zone, so the server's
 * HTML and the browser's first render match (a bare toLocaleString uses each
 * environment's own zone, and a UTC server and a Pacific browser can disagree
 * on the date).
 */
export function formatConsentTime(iso: string): string {
  const time = new Date(iso).toLocaleString("en-US", {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `${time} UTC`;
}
