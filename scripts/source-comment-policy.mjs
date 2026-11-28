/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import ts from 'typescript';

export function parseSource(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (!Array.isArray(tree.parseDiagnostics) || tree.parseDiagnostics.length) {
    throw new Error(`Cannot parse ${file}; comment checks require valid source`);
  }
  return tree;
}

export function sourceComments(file, source) {
  const tree = parseSource(file, source);
  const ranges = new Map();
  const collect = (position) => {
    for (const range of [
      ...(ts.getLeadingCommentRanges(source, position) ?? []),
      ...(ts.getTrailingCommentRanges(source, position) ?? []),
    ]) ranges.set(range.pos, range);
  };
  const visit = (node) => {
    collect(node.pos);
    collect(node.end);
    for (const child of node.getChildren(tree)) visit(child);
  };
  visit(tree);
  const groups = [];
  for (const range of [...ranges.values()].sort((a, b) => a.pos - b.pos)) {
    const text = source.slice(range.pos, range.end);
    const previous = groups.at(-1);
    if (previous?.text.startsWith('//') && text.startsWith('//') &&
        /^\n[ \t]*$/.test(source.slice(previous.end, range.pos))) {
      previous.end = range.end;
      previous.text = source.slice(previous.pos, range.end);
    } else {
      groups.push({ ...range, text, line: tree.getLineAndCharacterOfPosition(range.pos).line + 1 });
    }
  }
  return groups;
}

export function commentBody(text) {
  return text.replace(/^\/\*\*?|\*\/$/g, '').replace(/^\s*(?:\/\/|\*) ?/gm, '').trim();
}

export function stripComments(file, source) {
  return ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
    .printFile(parseSource(file, source));
}

export function addedComments(before, after, { exact = false } = {}) {
  const counts = new Map();
  const key = (comment) => exact ? comment.text : commentBody(comment.text).replace(/\s+/g, ' ');
  for (const comment of before) counts.set(key(comment), (counts.get(key(comment)) ?? 0) + 1);
  return after.filter((comment) => {
    const value = key(comment);
    const count = counts.get(value) ?? 0;
    if (!count) return true;
    counts.set(value, count - 1);
    return false;
  });
}

function isColor(text, match) {
  const token = match[0];
  const context = text.slice(Math.max(0, match.index - 60), match.index);
  const issueLabel = /\b(?:issue|PR|widget|path|error boundary|AppErrorBoundary|metadata|lives on|decision on)\s*\(?$/i.test(context);
  return !issueLabel && (/^#[\da-f]{3,6}$/i.test(token)) &&
    (/[a-f]/i.test(token) || /^#0/.test(token) || /\b(?:color|colour|bg|background)\s*[:=]?\s*\(?$/i.test(context));
}

export function garbleFailures(before, after) {
  const failures = [];
  for (const comment of addedComments(before, after, { exact: true })) {
    const body = commentBody(comment.text);
    const report = (message) => failures.push({ line: comment.line, message });
    if (/^(?:\/\/|\/\*\*?|\s*\*) {2,}\S/m.test(comment.text)) report('double space after comment marker');
    if (/\(\s*\)/.test(body.replace(/[\w.]\(\)|\(\)\s*=>/g, ''))) report('empty parentheses');
    if (/^(?:\/\/|\s*\*)\s*[,.:;]/m.test(comment.text) || /^[,.:;]/.test(body)) report('comment starts with punctuation');
    if ((body.match(/\(/g) ?? []).length > (body.match(/\)/g) ?? []).length) report('unclosed parenthesis');
    if (/(?:\bsee\s*$|(?:^|—\s*|\n\s*)see\s*[.!]\s*$)/i.test(body)) report('dangling see reference');
  }
  const oldText = before.map((c) => c.text).join('\n');
  const newText = after.map((c) => c.text).join('\n');
  const occurrences = (text, token) => text.split(token).length - 1;
  const reportedColors = new Set();
  for (const match of oldText.matchAll(/#[0-9a-f]{3,6}\b/gi)) {
    if (reportedColors.has(match[0])) continue;
    if (isColor(oldText, match) && occurrences(newText, match[0]) < occurrences(oldText, match[0])) {
      reportedColors.add(match[0]);
      failures.push({ line: 1, message: `removed color ${match[0]}` });
    }
  }
  for (const match of oldText.matchAll(/(?<![\w/\\>\].<])(?<!\]`)\/(?:[a-z0-9_.-]+|\[[\w.-]+\])(?:\/(?:[\w.*-]+|\[[\w.-]+\]))*/gi)) {
    const route = match[0];
    if (!newText.includes(route) && newText.includes(route.slice(1))) {
      failures.push({ line: 1, message: `path lost leading slash: ${route}` });
    }
  }
  return failures;
}

export function historyReferences(comment) {
  const body = commentBody(comment.text).replace(/\s+/g, ' ');
  const narration = /\b(?:round[ -]+\d+|review[ -]+(?:round|finding)|(?:Codex|Devin|CodeRabbit|Claude|GLM|Kimi|Gemini|Copilot|AI agent|AI bot|agent|bot)\s+(?:review|r\d+\b|#|HIGH\b|MEDIUM\b|LOW\b)|cross-vendor review)\b/i.test(body);
  const issues = new Set();
  for (const match of body.matchAll(/\b(?:The-AIE\/Conference-OS#|https?:\/\/github\.com\/The-AIE\/Conference-OS\/(?:issues|pull)\/|(?:issue|PR|pull request)\s+#?)(\d+)\b/gi)) {
    issues.add(Number(match[1]));
  }
  for (const match of body.matchAll(/(?<![\w/#])#(\d+)\b/g)) {
    const context = body.slice(Math.max(0, match.index - 70), match.index);
    if (isColor(body, match) || /\b(?:React error|XML|character reference(?: body)?|selector|CSS id)\s*(?:\(\s*)?`?$/i.test(context)) continue;
    issues.add(Number(match[1]));
  }
  return { narration, issues: [...issues] };
}

export async function checkHistory(comments, issueExists) {
  const failures = [];
  const known = new Map();
  for (const comment of comments) {
    const { narration, issues } = historyReferences(comment);
    if (narration) failures.push({ line: comment.line, message: 'review-round or agent narration' });
    for (const number of issues) {
      if (!known.has(number)) known.set(number, await issueExists(number));
      if (!known.get(number)) failures.push({ line: comment.line, message: `issue/PR #${number} does not exist in this repository` });
    }
  }
  return failures;
}
