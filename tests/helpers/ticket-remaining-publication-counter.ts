/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export function executableInvalidationCount(contents: string): number {
  const withoutComments = contents
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  return withoutComments.match(
    /\binvalidatePublicTicketRemainingCounts\(\);/g,
  )?.length ?? 0;
}
