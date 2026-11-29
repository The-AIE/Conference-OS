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

/** Individual comment ranges from an already parsed source, without merging line comments. */
export function sourceCommentRanges(tree) {
  const source = tree.text;
  const ranges = new Map();
  const jsxText = [];
  const findJsxText = (node) => {
    if (ts.isJsxText(node)) jsxText.push({ start: node.pos, end: node.end });
    ts.forEachChild(node, findJsxText);
  };
  findJsxText(tree);
  const collect = (position) => {
    for (const range of [
      ...(ts.getLeadingCommentRanges(source, position) ?? []),
      ...(ts.getTrailingCommentRanges(source, position) ?? []),
    ]) {
      // Range helpers scan raw trivia, so adjacent JSX boundaries need the same exclusion.
      if (!jsxText.some(({ start, end }) => range.pos >= start && range.pos < end)) {
        ranges.set(range.pos, range);
      }
    }
  };
  const visit = (node) => {
    collect(node.pos);
    collect(node.end);
    for (const child of node.getChildren(tree)) visit(child);
  };
  visit(tree);
  return [...ranges.values()].sort((a, b) => a.pos - b.pos)
    .map((range) => ({ ...range, text: source.slice(range.pos, range.end), line: tree.getLineAndCharacterOfPosition(range.pos).line + 1 }));
}

export function sourceComments(file, source) {
  const tree = parseSource(file, source);
  const groups = [];
  for (const range of sourceCommentRanges(tree)) {
    const text = source.slice(range.pos, range.end);
    const previous = groups.at(-1);
    if (previous?.text.startsWith('//') && text.startsWith('//') &&
        /^\r?\n[ \t]*$/.test(source.slice(previous.end, range.pos))) {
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
  const issueLabel = /\b(?:issue|PR|widget|path|error boundary|AppErrorBoundary|metadata|lives on|decision on|depends on)\s*\(?$/i.test(context);
  const colorContext = /\b(?:color|colour|bg|background|foreground|fill|stroke|border(?:-color)?|outline(?:-color)?|box-shadow)[ \t]*[:=]?[ \t]*(?:(?:\d+(?:\.\d+)?(?:px|em|rem|%)?|solid|dashed|dotted|double|inset|outset)[ \t]+)*$/i.test(context) ||
    /^[ \t]+on[ \t]+(?:white|black|red|green|blue|gray|grey|#[\da-f]{3,8})\b/i.test(text.slice(match.index + token.length));
  if (/^#\d{3}$/.test(token)) return !issueLabel && colorContext;
  return !issueLabel && (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(token)) &&
    (/[a-f]/i.test(token) || /^#0/.test(token) || /^#\d{6}(?:\d{2})?$/.test(token) || /\b(?:color|colour|bg|background)\s*[:=]?\s*\(?$/i.test(context));
}

export function garbleFailures(before, after) {
  const failures = [];
  for (const comment of addedComments(before, after, { exact: true })) {
    const body = commentBody(comment.text);
    const report = (message) => failures.push({ line: comment.line, message });
    if (/^[ \t]*(?:\/\/|\/\*\*?|\*) {2,}\S/m.test(comment.text)) report('double space after comment marker');
    if (/\(\s*\)/.test(body.replace(/[\w.]\(\)|\(\)\s*=>/g, ''))) report('empty parentheses');
    if (/^[ \t]*(?:\/\/|\*)[ \t]*[,.:;]/m.test(comment.text) || /^[,.:;]/.test(body)) report('comment starts with punctuation');
    if ((body.match(/\(/g) ?? []).length > (body.match(/\)/g) ?? []).length) report('unclosed parenthesis');
    if (/(?:\bsee\s*$|(?:^|—\s*|\n\s*)see\s*[.!]\s*$)/i.test(body)) report('dangling see reference');
  }
  const oldText = before.map((c) => c.text).join('\n');
  const newText = after.map((c) => c.text).join('\n');
  const occurrences = (text, token) => text.split(token).length - 1;
  const reportedColors = new Set();
  for (const match of oldText.matchAll(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b/gi)) {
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
  const body = commentBody(comment.text);
  const narration = /\b(?:round-\d+|round +\d+(?=\s*(?:$|:|—)|\s+(?:review|finding|fix|blocker|HIGH|MEDIUM|LOW)\b)|review[ -]+(?:round|finding)|(?:Codex|Devin|CodeRabbit|Claude|GLM|Kimi|Gemini|Copilot|AI agent|AI bot|agent|bot)\s+(?:review(?!\s+queue\b)|r\d+\b|#|HIGH\b|MEDIUM\b|LOW\b)|cross-vendor review)\b/i.test(body.replace(/\s+/g, ' '));
  const issues = new Set();
  const foreignReferences = new Set();
  for (const pattern of [
    /(?<![\w/.:~-])((?:[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+)#(\d+)\b/g,
    /https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)\b/gi,
  ]) {
    for (const match of body.matchAll(pattern)) {
      if (['the-aie/conference-os', 'conference-os'].includes(match[1].toLowerCase())) issues.add(Number(match[2]));
      else foreignReferences.add(`${match[1]}#${match[2]}`);
    }
  }
  for (const match of body.matchAll(/\b(?:(?:issue|PR|pull request)\s+#?|GH-)(\d+)\b/gi)) issues.add(Number(match[1]));
  for (const match of body.matchAll(/(?<![\w/#])#(\d+)\b/g)) {
    const context = body.slice(Math.max(0, match.index - 70), match.index);
    if (isColor(body, match) || /\b(?:React error|XML|character reference(?: body)?|selector|CSS id)\s*(?:\(\s*)?`?$/i.test(context)) continue;
    issues.add(Number(match[1]));
  }
  return { narration, issues: [...issues], ...(foreignReferences.size ? { foreignReferences: [...foreignReferences] } : {}) };
}

export async function checkHistory(comments, issueExists) {
  const analyzed = comments.map((comment) => ({ comment, ...historyReferences(comment) }));
  const numbers = [...new Set(analyzed.flatMap((item) => item.issues))];
  const known = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, numbers.length) }, async () => {
    while (next < numbers.length) {
      const number = numbers[next++];
      known.set(number, await issueExists(number));
    }
  }));
  const failures = [];
  for (const { comment, narration, issues, foreignReferences = [] } of analyzed) {
    const report = (message) => failures.push({ ...(comment.file ? { file: comment.file } : {}), line: comment.line, message });
    if (narration) report('review-round or agent narration');
    for (const reference of foreignReferences) report(`cross-repository issue/PR reference ${reference}`);
    for (const number of issues) {
      if (!known.get(number)) report(`issue/PR #${number} does not exist in this repository`);
    }
  }
  return failures;
}

// Coordinator follow-up: DSAR comment cleanup remains in the #409 stack (Refs #413).
// Exempt only these four exact file/line/text combinations; changed prose must pass the sensor.
export const DSAR_HISTORY_BASELINE = [
  {
    "file": "src/inngest/data-subject-request-watchdog.ts",
    "line": 6,
    "text": "/**\n * Stale DataSubjectRequest recovery (#1608).\n *\n * `eraseDataSubject` creates a PROCESSING row, then runs the erasure inside\n * an interactive transaction. A crash (or a thrown error whose FAILED\n * catch-write itself fails) can leave that row PROCESSING forever \u2014 the\n * subject may be fully intact (rolled back) or the catch never ran. This\n * cron finds those rows and transitions them to FAILED so they surface in\n * the existing compliance UI for an admin re-trigger.\n *\n * Never auto-resolves to COMPLETED. A watchdog must not manufacture a\n * success state; only a real completed erasure may claim completion.\n * Re-running erasure after FAILED is safe: skip-if-redacted is idempotent.\n */"
  },
  {
    "file": "src/inngest/data-subject-request-watchdog.ts",
    "line": 100,
    "text": "// Round-2 review: the FAILED transition and its audit record must be\n    // one transaction. As separate autocommit writes, an audit-insert\n    // failure after the status flip left a FAILED row whose retry is\n    // filtered out by the PROCESSING predicate \u2014 the promised compliance\n    // record would never be created. Atomic: both persist or neither."
  },
  {
    "file": "src/lib/data-subject-rights/subject.ts",
    "line": 75,
    "text": "/**\n * Interactive-transaction budget for one subject's erasure.\n *\n * Prisma's default interactive-transaction `timeout` is 5s. Erasure used to\n * issue one write per row for registrations, registration answers,\n * scholarship applications, virtual registrations, ticket orders, group\n * seats, CFP submissions, speaker comms, volunteer profiles, and volunteer\n * benefit grants. An earlier comment called that \"seven\" loops; that count\n * left out volunteer profiles and grants. Those writes are now one\n * `updateMany` per distinct erasure payload, except volunteer profiles,\n * which stay one `update` per profile because `volunteerProfileErasureUpdate`\n * derives the alias from `profile.id` (known limit: profile writes still\n * grow with the number of live profiles). Serializable isolation, this 30s\n * timeout, and the 10s maxWait are unchanged. Revisit (and escalate to the\n * #1608 1b step-machine) if distinct payload groups, or the volunteer\n * profile count, still exceed the budget.\n */"
  },
  {
    "file": "src/lib/data-subject-rights/index.ts",
    "line": 6,
    "text": "/**\n * GDPR/CCPA data-subject rights (#140): export + erase/anonymize.\n *\n * Erasure anonymizes PII in place (no hard deletes) so financial/order\n * referential integrity is preserved. Export is scoped strictly to the\n * subject email and any clerkUserId values found on that subject's rows.\n */"
  }
];

export function isKnownHistoryBaseline(file, comment) {
  return DSAR_HISTORY_BASELINE.some((entry) => entry.file === file && entry.line === comment.line && entry.text === comment.text);
}
