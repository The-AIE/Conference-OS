/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import ts from 'typescript';
import { parseSource, sourceCommentRanges } from './source-comment-policy.mjs';

// Tool directives affect compilation, linting, coverage, formatting or bundling.
// Match anywhere in each comment, including block/JSDoc continuation lines.
// Unknown directive-like tokens fail closed; adjacent ordinary prose can still change.
const CONTROL_COMMENT = /(?:\/\/\/\s*<reference\b)|\beslint\b|\b(?:global|globals|exported|jshint|jslint)\b|@ts-|\b(?:istanbul|c8|v8)\s+ignore\b|\bprettier-ignore\b|\b(?:webpack|turbopack)\w*\b|[@#]__(?:PURE|NO_SIDE_EFFECTS)__|@(?:vite-ignore|next\/|jsx\w*\b|flow\b|noflow\b)|\b(?:biome-ignore|deno-lint-ignore|oxlint|noinspection|nolint|nosemgrep|noqa|NOSONAR)\b|[#@]\s*source(?:Mapping)?URL\s*=|\bgitleaks:allow\b|\b(?:deepcode|snyk)\s+ignore\b|\b[\w@#/-]+[:-](?:ignore|allow|disable|enable|nocheck|expect-error|nolint|nosemgrep|noqa|pragma)\b/i;
const LINE_CONTROL_COMMENT = /\beslint-disable-next-line\b|@ts-(?:expect-error|ignore)\b/i;

/** Preserve control comments verbatim when split guards normalize explanatory prose. */
export function declarationDirectives(file, source) {
  return sourceCommentRanges(parseSource(file, source))
    .filter((comment) => CONTROL_COMMENT.test(comment.text)).map((comment) => comment.text);
}

/** Include adjacent trivia, conservatively pinning following line controls across splits. */
export function declarationSourceText(tree, node) {
  const leading = ts.getLeadingCommentRanges(tree.text, node.getFullStart()) ?? [];
  const trailing = ts.getTrailingCommentRanges(tree.text, node.getEnd()) ?? [];
  // A control in the gap belongs to both boundary declarations. Moving either
  // side must preserve it until full-file directive scope is modeled.
  const followingControls = (ts.getLeadingCommentRanges(tree.text, node.getEnd()) ?? [])
    .filter((comment) => LINE_CONTROL_COMMENT.test(tree.text.slice(comment.pos, comment.end)));
  const end = Math.max(node.getEnd(), trailing.at(-1)?.end ?? 0, followingControls.at(-1)?.end ?? 0);
  return tree.text.slice(leading[0]?.pos ?? node.getStart(tree), end);
}

/** Parse once, ignoring prose while pinning each control comment to its neighboring tokens. */
export function normalizeDeclarationText(text) {
  const tree = parseSource('declaration.ts', String(text));
  const tokens = [];
  const visit = (node) => {
    // JSDoc has its own token-like nodes, which are not executable anchors.
    if (ts.isJSDoc(node)) return;
    if (node.kind >= ts.SyntaxKind.FirstToken && node.kind <= ts.SyntaxKind.LastToken) {
      if (node.kind !== ts.SyntaxKind.EndOfFileToken) tokens.push(node);
      return;
    }
    for (const child of node.getChildren(tree)) visit(child);
  };
  visit(tree);
  const line = (position) => tree.getLineAndCharacterOfPosition(position).line;
  const directives = sourceCommentRanges(tree).filter((comment) => CONTROL_COMMENT.test(comment.text)).map((comment) => {
    const index = tokens.findIndex((token) => token.getStart(tree) >= comment.end);
    const beforeToken = index === -1 ? tokens.length : index;
    const previous = tokens[beforeToken - 1];
    const next = tokens[beforeToken];
    return {
      text: comment.text,
      beforeToken,
      // Inline/next-line controls can change meaning without crossing a token.
      previousLineGap: previous ? line(comment.pos) - line(previous.end - 1) : null,
      nextLineGap: next ? line(next.getStart(tree)) - line(comment.end - 1) : null,
    };
  });
  return JSON.stringify({
    code: ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printFile(tree),
    directives,
  });
}
