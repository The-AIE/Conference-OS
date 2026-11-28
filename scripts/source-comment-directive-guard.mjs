/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { sourceComments } from './source-comment-policy.mjs';

/** Preserve control comments verbatim when split guards normalize explanatory prose. */
export function declarationDirectives(file, source) {
  const directives = [];
  for (const comment of sourceComments(file, source)) {
    if (/(?:\beslint-|@ts-)/.test(comment.text)) directives.push(comment.text);
  }
  return directives;
}
