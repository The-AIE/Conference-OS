#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Front-door doc checker.
 *
 * Fails closed. A doc that cannot be read, a package.json that cannot be
 * parsed, a glob that cannot be evaluated, or a path that escapes the
 * repository is a violation. None of those is reported as a pass.
 *
 * Checks README.md, ARCHITECTURE.md, CONTRIBUTING.md, and Markdown under docs/:
 * - a relative link whose target is missing
 * - a backticked repo path that does not exist
 * - an `npm run <key>` whose key is not a script
 * - zero quickstart commands in README.md
 *
 * Known limits (each one has a test that locks the behavior):
 * - Fenced code is not scanned for Markdown links. A fence is not a link.
 *   The same broken target outside a fence is a violation.
 * - A fence that is still open at end of file is `unclosed-fence`. The tail
 *   was not scanned, so the run fails instead of treating that tail as clean.
 * - A site-absolute link (`/organizer`) is not a repository file.
 * - A backticked token is a repo path only when it is location-shaped:
 *   it contains `/` and its first segment is a top-level entry (or it
 *   starts with `./`, `../`, or `@/`), it starts with `.`, it is an
 *   exact top-level name, it ends with `.md` or `.json`, or it has at
 *   least two dots and a source extension (`vitest.config.ts`).
 *   `page.tsx`, `tools/list`, env keys, and symbols are not repo paths.
 * - `npm test` without `run` is not compared to package.json scripts.
 * - `npm run` whose key is not on the same line is `malformed-npm-run`,
 *   not a skip.
 */

import {
  globSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FRONT_DOOR_FILES = ['README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md'];
const CITED_PATH_FILES = new Set(['DOCUMENTATION.md', 'docs/DEPLOYMENT.md', 'docs/api/inventory.md', 'docs/runbooks/ata-upgrade.md']);

export const README_LINE_LIMIT = 200;

const ALIAS_EXTENSIONS = ['.ts', '.tsx', '.mjs', '.js', '.mts'];

export function lineCount(text) {
  if (text.length === 0) return 0;
  const parts = text.split('\n');
  return text.endsWith('\n') ? parts.length - 1 : parts.length;
}

export function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

export function countQuickstartCommands(text) {
  const patterns = [
    /\bnpm[ \t]+ci\b/g,
    /\bnpm[ \t]+run[ \t]+\S+/g,
    /\bcp[ \t]+\.env\.example[ \t]+\.env\b/g,
    /\bnpx[ \t]+prisma[ \t]+generate\b/g,
    /\bnpx[ \t]+prisma[ \t]+migrate[ \t]+deploy\b/g,
    /\bnode[ \t]+(?:--test[ \t]+)?scripts\/\S+/g,
  ];
  let count = 0;
  for (const pattern of patterns) {
    const found = text.match(pattern);
    if (found) count += found.length;
  }
  return count;
}

function violation(code, file, line, detail) {
  return { code, file, line, detail };
}

function loadScripts(root, violations) {
  let text;
  try {
    text = readFileSync(join(root, 'package.json'), 'utf8');
  } catch (error) {
    violations.push(
      violation(
        'unreadable-package-json',
        'package.json',
        1,
        `cannot read package.json: ${error.code || error.message}`
      )
    );
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    violations.push(
      violation(
        'unreadable-package-json',
        'package.json',
        1,
        `cannot parse package.json: ${error.message}`
      )
    );
    return null;
  }
  if (
    !parsed ||
    typeof parsed.scripts !== 'object' ||
    parsed.scripts === null ||
    Array.isArray(parsed.scripts)
  ) {
    violations.push(
      violation(
        'unreadable-package-json',
        'package.json',
        1,
        'package.json scripts is missing or not an object'
      )
    );
    return null;
  }
  return parsed.scripts;
}

function topLevelNames(root) {
  try {
    return new Set(readdirSync(root));
  } catch (error) {
    return { error };
  }
}

function insideRoot(root, abs) {
  const rootAbs = resolve(root);
  const rel = relative(rootAbs, abs);
  if (rel === '') return true;
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  return true;
}

function locateExact(root, relPosix) {
  const segments = relPosix.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0) return { ok: false, code: 'missing-target', detail: relPosix };
  if (segments.includes('..')) return { ok: false, code: 'path-escapes-repo', detail: relPosix };
  let current = resolve(root);
  for (const segment of segments) {
    let names;
    try {
      names = readdirSync(current);
    } catch (error) {
      return {
        ok: false,
        code: 'cannot-resolve',
        detail: `cannot list ${current}: ${error.code || error.message}`,
      };
    }
    if (!names.includes(segment)) return { ok: false, code: 'missing-target', detail: relPosix };
    current = join(current, segment);
  }
  try {
    statSync(current);
  } catch {
    return { ok: false, code: 'missing-target', detail: relPosix };
  }
  try {
    const realRoot = realpathSync(resolve(root));
    const realTarget = realpathSync(current);
    if (!insideRoot(realRoot, realTarget)) {
      return { ok: false, code: 'path-escapes-repo', detail: relPosix };
    }
  } catch (error) {
    return {
      ok: false,
      code: 'cannot-resolve',
      detail: `cannot resolve ${relPosix}: ${error.code || error.message}`,
    };
  }
  return { ok: true };
}

function existsExact(root, relPosix) {
  return locateExact(root, relPosix).ok;
}

function resolveRepoPath(root, fromDir, relPath) {
  const abs = resolve(fromDir, relPath);
  if (!insideRoot(root, abs)) {
    return { ok: false, code: 'path-escapes-repo', detail: relPath };
  }
  const rel = relative(resolve(root), abs).split('\\').join('/');
  return locateExact(root, rel);
}

function unclosedFenceLine(text) {
  const lines = text.split('\n');
  let fence = null;
  let openedAt = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    const open = fenceMarker(line);
    if (open) {
      fence = open;
      openedAt = i + 1;
    }
  }
  return fence ? openedAt : 0;
}

function fenceMarker(line) { const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, '')); return !match || (match[1][0] === '`' && match[2].includes('`')) ? null : match[1]; }

function closesFence(line, fence) { const normalized = line.replace(/\r$/, ''), marker = fenceMarker(normalized); return marker?.[0] === fence[0] && marker.length >= fence.length && /^[ \t]*$/.test(normalized.slice(normalized.indexOf(marker) + marker.length)); }

function markdownColumns(text) { let column = 0; for (const character of text) column += character === '\t' ? 4 - (column % 4) : 1; return column; }

function indentationColumns(text) { return markdownColumns(text.match(/^[ \t]*/)?.[0] ?? ''); }

function listItemIndent(line) { const match = /^([ \t]*)(?:[-+*]|\d{1,9}[.)])([ \t]+)/.exec(line); return match ? { marker: indentationColumns(match[1]), content: markdownColumns(match[0]) } : null; }

function indentedCodeLines(lines) { const result = [], stack = []; let previousBlank = true, previousCode = false; for (const raw of lines) { const line = raw.replace(/\r$/, ''); if (line.trim() === '') { result.push(false); previousBlank = true; previousCode = false; continue; } const indent = indentationColumns(line); while (stack.length && indent < stack.at(-1).content) stack.pop(); const codeIndent = (stack.at(-1)?.content ?? 0) + 4; const code = indent >= codeIndent && (previousBlank || previousCode); result.push(code); previousBlank = false; previousCode = code; if (code) continue; const item = listItemIndent(line); if (!item) continue; while (stack.length && item.marker <= stack.at(-1).marker) stack.pop(); stack.push(item); } return result; }

function maskFencesAndInlineCode(text) {
  const lines = text.split('\n');
  const indentedCode = indentedCodeLines(lines);
  let fence = null;
  const masked = lines.map((line, index) => {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      return ' '.repeat(line.length);
    }
    if (indentedCode[index]) return ' '.repeat(line.length);
    const open = fenceMarker(line);
    if (open) {
      fence = open;
      return ' '.repeat(line.length);
    }
    return maskInlineCode(line);
  });
  return masked.join('\n');
}

function maskInlineCode(line) {
  let out = '';
  let index = 0;
  while (index < line.length) {
    if (line[index] !== '`') {
      out += line[index];
      index += 1;
      continue;
    }
    let ticks = 0;
    while (line[index + ticks] === '`') ticks += 1;
    const marker = '`'.repeat(ticks);
    const close = line.indexOf(marker, index + ticks);
    if (close === -1) {
      out += line.slice(index);
      break;
    }
    out += ' '.repeat(close + ticks - index);
    index = close + ticks;
  }
  return out;
}

export function githubSlug(raw) {
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/`+/g, '')
    .replace(/[^\p{Letter}\p{Number}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return text;
}

function headingSlugs(text) {
  const lines = text.split('\n'), slugs = new Set(), seen = new Map();
  let fence = null;
  const add = (raw) => { const base = githubSlug(raw); if (!base) return; const n = seen.get(base) || 0; seen.set(base, n + 1); slugs.add(n === 0 ? base : `${base}-${n}`); };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/\r$/, '');
    if (fence) { if (closesFence(line, fence)) fence = null; continue; }
    const open = fenceMarker(line);
    if (open) { fence = open; continue; }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) add(heading[2]);
    else if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(line) && index > 0) {
      const candidate = lines[index - 1].replace(/\r$/, ''); if (candidate.trim() && !/^(?: {4}|\t| {0,3}(?:#{1,6}(?:\s|$)|>|(?:[-+*]|\d+[.)])(?:[ \t]+|$)|(?:[*_-][ \t]*){3,}|<))/.test(candidate) && !fenceMarker(candidate)) add(candidate.trim());
    }
  }
  return slugs;
}

function classifyUrl(raw) {
  let url = raw.trim();
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1).trim();
  if (url === '') return { kind: 'broken', detail: 'empty link target' };
  let decoded;
  try {
    decoded = decodeURIComponent(url);
  } catch (error) {
    return { kind: 'broken', detail: `undecodable link target: ${error.message}` };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith('//')) {
    return { kind: 'external' };
  }
  if (decoded.startsWith('/')) return { kind: 'site' };
  if (decoded.startsWith('#')) return { kind: 'anchor', anchor: decoded.slice(1) };
  const hash = decoded.indexOf('#');
  const query = decoded.indexOf('?');
  let cut = decoded.length;
  if (hash >= 0) cut = Math.min(cut, hash);
  if (query >= 0) cut = Math.min(cut, query);
  const filePart = decoded.slice(0, cut);
  if (filePart === '') return { kind: 'anchor', anchor: decoded.slice(hash + 1) };
  return { kind: 'file', file: filePart, anchor: hash >= 0 ? decoded.slice(hash + 1) : null };
}

function checkLinks(root, file, text) {
  const violations = [];
  const masked = maskFencesAndInlineCode(text);
  const slugs = headingSlugs(text);
  const fromDir = join(root, dirname(file));
  const targets = [];

  const inline = /(!?\[[^\]]*])\((<[^>]*>|[^)\s]*)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
  let match;
  while ((match = inline.exec(masked))) {
    targets.push({ url: match[2], index: match.index });
  }

  const reference = /^\[([^\]]+)]:[ \t]*(\S+)/gm;
  while ((match = reference.exec(masked))) {
    targets.push({ url: match[2], index: match.index });
  }

  const autolink = /<([^>\s]+)>/g;
  while ((match = autolink.exec(masked))) {
    const candidate = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) continue;
    if (
      candidate.startsWith('./') ||
      candidate.startsWith('../') ||
      candidate.startsWith('#') ||
      candidate.includes('/')
    ) {
      targets.push({ url: candidate, index: match.index });
    }
  }

  const htmlAttr = /\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  while ((match = htmlAttr.exec(masked))) {
    targets.push({ url: match[1] || match[2], index: match.index });
  }

  for (const target of targets) {
    const line = lineAt(text, target.index);
    const classified = classifyUrl(target.url);
    if (classified.kind === 'external' || classified.kind === 'site') continue;
    if (classified.kind === 'broken') {
      violations.push(violation('broken-relative-link', file, line, classified.detail));
      continue;
    }
    if (classified.kind === 'anchor') {
      const slug = githubSlug(classified.anchor);
      if (!slug || !slugs.has(slug)) {
        violations.push(
          violation(
            'broken-relative-link',
            file,
            line,
            `missing heading #${classified.anchor}`
          )
        );
      }
      continue;
    }
    const resolved = resolveRepoPath(root, fromDir, classified.file);
    if (!resolved.ok) {
      const code = resolved.code === 'missing-target' ? 'broken-relative-link' : resolved.code;
      violations.push(
        violation(code, file, line, `${classified.file} (${resolved.detail})`)
      );
      continue;
    }
    if (classified.anchor && classified.file.endsWith('.md')) { let targetText;
      try { targetText = readFileSync(resolve(fromDir, classified.file), 'utf8'); } catch (error) { violations.push(violation('missing-doc', file, line, `cannot read ${classified.file}: ${error.code || error.message}`)); continue; }
      const slug = githubSlug(classified.anchor); if (!slug || !headingSlugs(targetText).has(slug)) violations.push(violation('missing-doc-section', file, line, `${classified.file} is missing heading #${classified.anchor}`));
    }
  }
  return violations;
}

function markdownFilesUnder(root, rel = '', pattern = /\.md$/) { const files = []; for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) { const child = rel ? `${rel}/${entry.name}` : entry.name; if (entry.isDirectory()) files.push(...markdownFilesUnder(root, child, pattern)); else if (entry.isFile() && pattern.test(entry.name)) files.push(child); } return files; }

export function checkRepositoryMarkdownLinks(root) { const rootFiles = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.md') && !FRONT_DOOR_FILES.includes(entry.name)).map((entry) => entry.name), docsDir = join(root, 'docs'), docsFiles = existsSync(docsDir) && statSync(docsDir).isDirectory() ? markdownFilesUnder(root, 'docs') : [], violations = [];
  for (const file of [...rootFiles, ...docsFiles].sort()) {
    let text; try { text = readFileSync(join(root, file), 'utf8'); } catch (error) { violations.push(violation('missing-doc', file, 1, `cannot read ${file}: ${error.code || error.message}`)); continue; }
    const openFence = unclosedFenceLine(text); if (openFence) violations.push(violation('unclosed-fence', file, openFence, 'a code fence is still open at end of file; links after it were not evaluated'));
    violations.push(...checkLinks(root, file, text)); if (CITED_PATH_FILES.has(file)) violations.push(...checkExactRepoCitations(root, file, text));
  }
  violations.push(...checkSourceRunbookCitations(root), ...checkOperationalDocContracts(root)); return { ok: violations.length === 0, violations }; }

function checkOperationalDocContracts(root) { const violations = [], normalize = (text) => text.replace(/^[ \t]*>[ \t]?/gm, '').replace(/\s+/g, ' ');
  const requireAll = (file, phrases, code) => { if (!existsSync(join(root, file))) return; const text = normalize(readFileSync(join(root, file), 'utf8')); if (phrases.some((phrase) => !text.includes(phrase.replace(/\s+/g, ' ')))) violations.push(violation(code, file, 1, 'required operational wording is incomplete')); };
  requireAll('docs/DEPLOYMENT.md', ['Every deployed environment, including Vercel Preview, refuses to start without signing material.', 'Public fallbacks are limited to local development/test or `VERCEL_ENV=development` unless `NEXT_PUBLIC_APP_ENV=production`.', 'Production requires a valid `SECRETS_ENCRYPTION_KEY`.'], 'missing-deployment-runtime-contract');
  requireAll('docs/DEPLOYMENT.md', ['Run `npx prisma migrate deploy` directly only against nonproduction databases; Production uses the reviewed `production-migrate` workflow.'], 'missing-deployment-migration-boundary');
  requireAll('GETTING_STARTED.md', ['`scripts/build.mjs` applies pending committed migrations during eligible nonproduction Vercel builds', 'Install-map production databases are not migrated during Vercel builds', 'reviewed production migration workflow', 'A missing migration file alone does not fail that protected production build'], 'missing-build-migration-refusal');
  const gettingStarted = existsSync(join(root, 'GETTING_STARTED.md')) ? normalize(readFileSync(join(root, 'GETTING_STARTED.md'), 'utf8')) : ''; if (/scripts\/build\.mjs.{0,160}migrate deploy.{0,80}every deployed environment/i.test(gettingStarted) || /schema change without a committed migration file.{0,80}fails (?:the )?(?:protected production )?build/i.test(gettingStarted)) violations.push(violation('inaccurate-build-migration-policy', 'GETTING_STARTED.md', 1, 'protected production builds do not apply migrations and do not fail solely because a migration file is absent'));
  const migrationPolicyFiles = ['docs/README.md', 'AGENTS.md', 'DOCUMENTATION.md', 'docs/runbooks/query-indexes.md', 'docs/release-architecture/staged-promotion-pipeline.md'];
  const migrationPolicy = ['Install-map and canonical production databases are never migrated during Vercel builds.', 'Eligible nonproduction builds apply pending committed migrations only when the target host is not protected.', 'Missing pending migration alone is logged and does not fail a protected production build.', 'Non-additive drift and destructive SQL still fail.', 'A Preview or Development build pointed at a protected host refuses.', 'Production apply runs through the reviewed `production-migrate` workflow.'];
  for (const file of migrationPolicyFiles) { requireAll(file, migrationPolicy, 'missing-build-migration-refusal'); if (!existsSync(join(root, file))) continue; const text = readFileSync(join(root, file), 'utf8'); if (/(?:production (?:schema )?apply|production applies migrations|deployed environments? apply)[^\n]{0,140}scripts\/build\.mjs|scripts\/build\.mjs[^\n]{0,140}(?:production (?:schema )?apply|deployed environments? apply)/i.test(text) || /(?:protected )?production build[^\n]{0,160}fails?[^\n]{0,100}(?:database differs|missing (?:pending )?migration|schema\.prisma)/i.test(text) || /npx prisma migrate deploy[^\n]{0,100}(?:build command override|during the build step)/i.test(text)) violations.push(violation('inaccurate-build-migration-policy', file, 1, 'production migration apply is workflow-only and protected builds do not fail solely for pending migration drift')); }
  requireAll('DOCUMENTATION.md', ['Event workspaces allow global admins, opted-in demo visitors, and active event members.'], 'inaccurate-organizer-access');
  requireAll('DOCUMENTATION.md', ['The current `MondayAdapter` in `src/lib/crm/adapter.ts` makes env-gated push calls to the Monday.com GraphQL API.', 'Historical per-event configuration', '`mondayBoardId` and `mondayApiKey` are not current `Event` fields.'], 'inaccurate-monday-documentation');
  requireAll('DOCUMENTATION.md', ['This subdomain rewrite is a historical example, not current `next.config.ts` configuration.'], 'inaccurate-historical-documentation');
  if (existsSync(join(root, 'DOCUMENTATION.md'))) { const text = readFileSync(join(root, 'DOCUMENTATION.md'), 'utf8'), section = text.match(/^## 5\. Public Pages\n([\s\S]*?)(?=^## 6\.)/m)?.[1] ?? '', removedRouteNotice = '`/api/comms/schedule`, `/api/reports/daily`, and `/api/comms/ticklers` are removed routes; scheduled work uses Inngest.';
    if (text.includes('Monday.com credentials (`mondayBoardId`, `mondayApiKey`) are stored per-event') || /Configured in `next\.config\.ts`:\s*```javascript\s*async rewrites\(\)/.test(text)) violations.push(violation('inaccurate-historical-documentation', 'DOCUMENTATION.md', 1, 'historical design is presented as current behavior'));
    const withoutRemovedRouteNotice = text.replace(removedRouteNotice, ''); if (['/api/comms/schedule', '/api/reports/daily', '/api/comms/ticklers'].some((route) => withoutRemovedRouteNotice.includes(route))) violations.push(violation('inaccurate-current-route', 'DOCUMENTATION.md', 1, 'removed cron-style route is presented as current'));
    for (const match of section.matchAll(/^\|[^|]+\|\s*`(\/[^`]+)`\s*\|/gm)) if (!existsSync(join(root, 'src/app/(public)', match[1], 'page.tsx'))) violations.push(violation('inaccurate-public-route', 'DOCUMENTATION.md', lineAt(text, text.indexOf(match[0])), `${match[1]} has no matching public page`));
  }
  const marker = "demo install's `neon.production.endpointFingerprint` in committed `config/install-database-map.json`"; requireAll('docs/DEPLOYMENT.md', [marker], 'inconsistent-demo-marker-source'); requireAll('docs/runbooks/demo-refresh.md', [marker], 'inconsistent-demo-marker-source'); requireAll('scripts/seed-ai-space-jam.ts', [marker.replaceAll('`', '')], 'inconsistent-demo-marker-source');
  for (const file of ['docs/DEPLOYMENT.md', 'docs/runbooks/demo-refresh.md', 'scripts/seed-ai-space-jam.ts']) if (existsSync(join(root, file)) && readFileSync(join(root, file), 'utf8').includes('operator-supplied private install map')) violations.push(violation('inconsistent-demo-marker-source', file, 1, 'unsupported install-map source wording'));
  const ataFile = 'docs/runbooks/ata-upgrade.md'; if (existsSync(join(root, ataFile))) { const text = readFileSync(join(root, ataFile), 'utf8'), start = text.search(/^## 3\./m), tail = start < 0 ? '' : text.slice(start), end = tail.slice(1).search(/^## /m);
    const section = (end < 0 ? tail : tail.slice(0, end + 1)).replace(/\s+/g, ' ');
    const required = ['sensitive Production pull', 'sensitive Preview pull', 'CLI deploy with no branch env override', 'node scripts/resolve-deployment-database-url.mjs --project <vercel-project> --target production --allow-protected --host-only', 'node scripts/resolve-deployment-database-url.mjs --project <vercel-project> --branch <git-branch> --target preview --host-only', 'git worktree add --detach <worktree-path> <target-sha>', 'cd <worktree-path>', 'vercel link --yes --project <vercel-project> --scope <team-scope>', 'vercel deploy --yes --scope <team-scope>', 'set -eu', 'test -n "$expected_host"', 'test -n "$actual_host"', "deployment's actual database host matches the host resolved before deployment", 'Deploy must never receive `-p`, `--public`, or `--project`', 'protected Production fingerprint withholds the URL and exits 2 unless `--allow-protected` is set', 'an unrecognized host is printed'];
    if (required.some((phrase) => !section.includes(phrase))) violations.push(violation('incomplete-ata-fallback-procedure', ataFile, 1, 'section 3 lacks a required failure mode or CLI command'));
    if (/vercel deploy[^\n]*(?:\s-p(?:[\s=]|$)|--public(?:[\s=]|$)|--project(?:[\s=]|$))/im.test(text)) violations.push(violation('unsafe-vercel-deploy-argv', ataFile, 1, 'deploy argv must omit project and public flags'));
    if (/deploy\s+`-p`\s+means\s+`--public`|`vercel deploy`\s+(?:does not accept|lacks)\s+`--project`|deploy\s+lacks\s+`--project`/i.test(section)) violations.push(violation('inaccurate-vercel-cli-claim', ataFile, 1, 'unversioned CLI semantics are not a stable safety contract'));
  }
  requireAll('AGENTS.md', ['npm run docs:check'], 'missing-docs-gate'); return violations; }

function checkExactRepoCitations(root, file, text) { const violations = [], topLevel = topLevelNames(root); if (topLevel.error) return violations; for (const span of inlineCodeSpans(text)) { const path = span.content.trim().replace(/:\d+(?::\d+)?$/, '').replace(/\/$/, ''), resolved = resolveRepoPath(root, root, path); if (path.includes('/') && topLevel.has(path.split('/')[0]) && !/[<>{}*?…]/.test(path) && !resolved.ok) violations.push(violation('missing-repo-path', file, lineAt(text, span.index), `${path} (${resolved.detail})`)); } return violations; }

function checkSourceRunbookCitations(root) { const violations = [], files = ['src', 'scripts'].flatMap((dir) => existsSync(join(root, dir)) ? markdownFilesUnder(root, dir, /^(?!.*\.test\.).*\.(?:ts|tsx|mjs|js)$/) : []).filter((file) => !file.startsWith('src/generated/'));
  for (const file of files) for (const [index, line] of readFileSync(join(root, file), 'utf8').split('\n').entries()) { for (const match of line.matchAll(/\brunbook\s*:\s*["'](docs\/[^"'#]+\.md)(?:#([^"']+))?["']/g)) { const resolved = resolveRepoPath(root, root, match[1]); if (!resolved.ok) violations.push(violation('missing-repo-path', file, index + 1, match[1])); else if (match[2] && !headingSlugs(readFileSync(join(root, match[1]), 'utf8')).has(githubSlug(match[2]))) violations.push(violation('missing-doc-section', file, index + 1, `${match[1]} is missing heading #${match[2]}`)); } for (const match of line.matchAll(/((?:docs\/runbooks\/)?[\w-]+\.md)\s+§(\d+)/g)) { const candidates = match[1].startsWith('docs/') ? [match[1]] : [`docs/runbooks/${match[1]}`, `docs/${match[1]}`, match[1]], runbook = candidates.find((candidate) => resolveRepoPath(root, root, candidate).ok) ?? candidates[0], resolved = resolveRepoPath(root, root, runbook); if (!resolved.ok) { violations.push(violation('missing-repo-path', file, index + 1, runbook)); continue; } if (!new RegExp(`^##[ \\t]+${match[2]}(?:\\.|[ \\t])`, 'm').test(readFileSync(join(root, runbook), 'utf8'))) violations.push(violation('missing-doc-section', file, index + 1, `${runbook} is missing heading §${match[2]}`)); } }
  return violations; }

/**
 * A backticked token is a repository path only when it names a location.
 * Returns null when the token is not a path.
 */
export function repoPathFromToken(token, topLevel) {
  const raw = token.trim();
  if (
    raw === '' ||
    /\s/.test(raw) ||
    raw.includes('=') ||
    raw.includes('://') ||
    raw.includes('$') ||
    raw.includes('|')
  ) {
    return null;
  }
  let body = raw.replace(/:\d+(?::\d+)?$/, '');
  if (body.endsWith('/')) body = body.slice(0, -1);
  if (body === '') return null;
  if (body.startsWith('@/')) return { kind: 'alias', spec: body };
  if (body.startsWith('./') || body.startsWith('../')) return { kind: 'path', path: body };
  if (body.includes('/')) {
    const first = body.split('/')[0];
    if (topLevel.has(first)) return { kind: 'path', path: body };
    // `tools/list` has no extension and is not a file. A token that names
    // an extension under a directory that is not in the repo is a missing
    // path, not a symbol (`scritps/foo.ts`).
    const base = body.split('/').pop();
    const extension = base.includes('.') ? base.split('.').pop() : '';
    const known = new Set([
      'ts', 'tsx', 'mjs', 'js', 'jsx', 'cjs', 'json', 'md', 'yml', 'yaml',
      'prisma', 'sh', 'css', 'txt', 'svg', 'jpg', 'png', 'webp',
    ]);
    if (known.has(extension)) return { kind: 'path', path: body };
    return null;
  }
  if (body.startsWith('.')) {
    // Local-only env files are created by the operator and are not in git.
    // Any other dotfile token is a repo path and must exist (.env.example,
    // .github, .githooks). A typo of those names fails.
    const localOnly = new Set([
      '.env',
      '.env.local',
      '.env.development',
      '.env.production',
      '.env.test',
    ]);
    if (localOnly.has(body)) return null;
    return { kind: 'path', path: body };
  }
  if (/\.(?:md|json)$/i.test(body)) return { kind: 'path', path: body };
  if (/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+\.(?:ts|tsx|mjs|js|yml|yaml)$/.test(body)) {
    return { kind: 'path', path: body };
  }
  if (topLevel.has(body)) return { kind: 'path', path: body };
  return null;
}

function inlineCodeSpans(text) {
  const spans = [];
  const lines = text.split('\n');
  const indentedCode = indentedCodeLines(lines);
  let offset = 0;
  let fence = null;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const newline = lineIndex === lines.length - 1 ? 0 : 1;
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      offset += line.length + newline;
      continue;
    }
    if (indentedCode[lineIndex]) {
      offset += line.length + newline;
      continue;
    }
    const open = fenceMarker(line);
    if (open) {
      fence = open;
      offset += line.length + newline;
      continue;
    }
    let index = 0;
    while (index < line.length) {
      if (line[index] !== '`') {
        index += 1;
        continue;
      }
      let ticks = 0;
      while (line[index + ticks] === '`') ticks += 1;
      const marker = '`'.repeat(ticks);
      const close = line.indexOf(marker, index + ticks);
      if (close === -1) break;
      spans.push({
        content: line.slice(index + ticks, close),
        index: offset + index,
      });
      index = close + ticks;
    }
    offset += line.length + newline;
  }
  return spans;
}

function aliasCandidates(spec) {
  const rest = spec.slice(2);
  const candidates = [`src/${rest}`];
  for (const ext of ALIAS_EXTENSIONS) candidates.push(`src/${rest}${ext}`);
  for (const ext of ALIAS_EXTENSIONS) candidates.push(`src/${rest}/index${ext}`);
  return candidates;
}

function globInside(root, pattern) {
  if (pattern.includes('..')) {
    return { ok: false, code: 'path-escapes-repo', detail: pattern };
  }
  let matches;
  try {
    const result = globSync(pattern, { cwd: root });
    if (result == null) {
      return { ok: false, code: 'cannot-resolve', detail: `glob returned nothing for ${pattern}` };
    }
    matches = Array.from(result);
  } catch (error) {
    return {
      ok: false,
      code: 'cannot-resolve',
      detail: `glob failed for ${pattern}: ${error.message}`,
    };
  }
  const inside = matches.filter((match) => {
    const abs = resolve(root, match);
    return insideRoot(root, abs) && existsExact(root, match.split('\\').join('/'));
  });
  if (inside.length === 0) {
    return { ok: false, code: 'missing-target', detail: pattern };
  }
  return { ok: true };
}

function checkRepoPaths(root, file, text, topLevel) {
  const violations = [];
  if (topLevel.error) {
    violations.push(
      violation(
        'cannot-resolve',
        file,
        1,
        `cannot list ${root}: ${topLevel.error.code || topLevel.error.message}`
      )
    );
    return violations;
  }
  const fromDir = join(root, dirname(file));
  for (const span of inlineCodeSpans(text)) {
    const classified = repoPathFromToken(span.content, topLevel);
    if (!classified) continue;
    const line = lineAt(text, span.index);
    if (classified.kind === 'alias') {
      const candidates = aliasCandidates(classified.spec);
      const found = candidates.some((candidate) => {
        if (candidate.includes('*') || candidate.includes('?')) return false;
        return existsExact(root, candidate);
      });
      if (!found) {
        violations.push(
          violation(
            'missing-repo-path',
            file,
            line,
            `${classified.spec} did not resolve under src/`
          )
        );
      }
      continue;
    }
    const path = classified.path;
    if (path.includes('*') || path.includes('?')) {
      const globbed = globInside(root, path.replace(/^\.\//, ''));
      if (!globbed.ok) {
        const code = globbed.code === 'missing-target' ? 'missing-repo-path' : globbed.code;
        violations.push(violation(code, file, line, globbed.detail));
      }
      continue;
    }
    const resolved = resolveRepoPath(root, path.startsWith('.') ? fromDir : root, path);
    if (!resolved.ok) {
      const code = resolved.code === 'missing-target' ? 'missing-repo-path' : resolved.code;
      violations.push(violation(code, file, line, `${path} (${resolved.detail})`));
    }
  }
  return violations;
}

function checkNpmRun(file, text, scripts) {
  const violations = [];
  const re = /npm[ \t]+run\b/g;
  let match;
  while ((match = re.exec(text))) {
    const line = lineAt(text, match.index);
    const rest = text.slice(match.index + match[0].length);
    const sameLine = rest.split('\n')[0];
    const trimmed = sameLine.trim();
    if (trimmed === '' || trimmed.startsWith('\\')) {
      violations.push(
        violation('malformed-npm-run', file, line, 'npm run has no script key on the same line')
      );
      continue;
    }
    const keyMatch = /^(?:"([^"]+)"|'([^']+)'|([^\s;&|`'",.)]+))/.exec(trimmed);
    if (!keyMatch) {
      violations.push(
        violation('malformed-npm-run', file, line, 'npm run key could not be read')
      );
      continue;
    }
    const key = keyMatch[1] || keyMatch[2] || keyMatch[3];
    if (scripts == null) continue;
    if (!Object.prototype.hasOwnProperty.call(scripts, key)) {
      violations.push(
        violation('unknown-npm-script', file, line, `npm run ${key} is not in package.json scripts`)
      );
    }
  }
  return violations;
}

function stripCommandTail(token) {
  return token.replace(/[),;:]+$/g, '');
}

function checkNodeScripts(root, file, text) {
  const violations = [];
  const re = /\bnode[ \t]+(?:--test[ \t]+)?scripts\/([^\s"'`]+)/g;
  let match;
  while ((match = re.exec(text))) {
    const token = stripCommandTail(match[1]);
    const line = lineAt(text, match.index);
    const rel = `scripts/${token}`;
    if (rel.includes('..')) {
      violations.push(violation('path-escapes-repo', file, line, rel));
      continue;
    }
    if (token.includes('*') || token.includes('?')) {
      const globbed = globInside(root, rel);
      if (!globbed.ok) {
        const code = globbed.code === 'missing-target' ? 'missing-script-file' : globbed.code;
        violations.push(violation(code, file, line, globbed.detail));
      }
      continue;
    }
    if (!existsExact(root, rel)) {
      violations.push(
        violation('missing-script-file', file, line, `${rel} does not exist`)
      );
    }
  }
  const copies = /\bcp[ \t]+\.env\.example[ \t]+\.env\b/g;
  if (copies.test(text) && !existsExact(root, '.env.example')) {
    violations.push(
      violation('missing-quickstart-source', file, 1, '.env.example does not exist')
    );
  }
  return violations;
}

export function checkFrontDoorDocs(root) {
  const violations = [];
  const docs = new Map();
  for (const name of FRONT_DOOR_FILES) {
    try {
      docs.set(name, readFileSync(join(root, name), 'utf8'));
    } catch (error) {
      violations.push(
        violation('missing-doc', name, 1, `cannot read ${name}: ${error.code || error.message}`)
      );
    }
  }

  const scripts = loadScripts(root, violations);
  const readme = docs.get('README.md');
  if (readme != null) {
    const lines = lineCount(readme);
    if (lines > README_LINE_LIMIT) {
      violations.push(
        violation(
          'readme-too-long',
          'README.md',
          lines,
          `README.md is ${lines} lines; limit is ${README_LINE_LIMIT}`
        )
      );
    }
    if (countQuickstartCommands(readme) === 0) {
      violations.push(
        violation(
          'no-quickstart-command',
          'README.md',
          1,
          'README.md has no quickstart command (npm ci, npm run <key>, cp .env.example .env, npx prisma generate, npx prisma migrate deploy, node scripts/<file>)'
        )
      );
    }
  }

  const listed = topLevelNames(root);
  for (const [name, text] of docs) {
    const openFence = unclosedFenceLine(text);
    if (openFence !== 0) {
      violations.push(
        violation(
          'unclosed-fence',
          name,
          openFence,
          'a code fence is still open at end of file; links and paths after it were not evaluated'
        )
      );
    }
    violations.push(...checkNpmRun(name, text, scripts));
    violations.push(...checkNodeScripts(root, name, text));
    violations.push(...checkLinks(root, name, text));
    violations.push(...checkRepoPaths(root, name, text, listed));
  }

  return { ok: violations.length === 0, violations };
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const frontDoor = checkFrontDoorDocs(root);
  const repositoryLinks = checkRepositoryMarkdownLinks(root);
  const violations = [...frontDoor.violations, ...repositoryLinks.violations];
  const result = { ok: violations.length === 0, violations };
  if (result.ok) {
    console.log('[front-door] OK');
    return;
  }
  console.error(`[front-door] ${result.violations.length} violation(s):`);
  for (const item of result.violations) {
    console.error(`  ${item.file}:${item.line}  [${item.code}]  ${item.detail}`);
  }
  process.exit(1);
}

if (isDirectRun()) main();
