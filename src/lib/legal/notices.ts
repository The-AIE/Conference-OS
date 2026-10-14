/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Single source for the legal notices rendered in public footers.
//
// AGPL-3.0 section 13: anyone who lets users interact with a modified
// ConferenceOS over a network must offer those users the Corresponding
// Source. Operators of a fork set NEXT_PUBLIC_SOURCE_CODE_URL to their own
// repository so the footer link points at the code actually running.

export const COPYRIGHT_NOTICE = "© 2026 Mark R. Hinkle";

export const LICENSE_NAME = "GNU AGPLv3";
export const LICENSE_URL = "https://www.gnu.org/licenses/agpl-3.0.html";

export const DEFAULT_SOURCE_CODE_URL = "https://github.com/The-AIE/conference-os";

export function sourceCodeUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SOURCE_CODE_URL?.trim();
  return configured || DEFAULT_SOURCE_CODE_URL;
}
