#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Doc-fact guard (issue #776).
 *
 * Fails when documentation, workflows, or scripts reassert a fact the code has
 * since retired. Prose drifts; this makes the most expensive drift mechanical.
 *
 * Why this exists: on 2026-07-22 issue #89 moved the deploy path from
 * `prisma db push` to `prisma migrate deploy`. Five days later four independent
 * sources still taught `db push` — including a CI bot that commented it on
 * every schema PR, and a generator that reproduced it into STATUS. Fixing the
 * prose by hand does not hold; this check does.
 *
 * Each rule is a retired fact plus the code that proves it retired. Add a rule
 * when you retire a fact, not when you notice drift.
 *
 * Historical text is allowed: a line is exempt when it carries an explicit
 * marker (see ALLOW_MARKERS) or lives under docs/archive/.
 *
 * Usage: node scripts/check-doc-facts.mjs
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

export function readOptionalText(file, reader = readFileSync) { try { return reader(file, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw error; return null; } }
export function loadVercelFacts(file, reader = readFileSync) {
  const text = readOptionalText(file, reader); if (text === null) return { cronPaths: [], diagnostic: null };
  try { const crons = JSON.parse(text).crons ?? []; if (!Array.isArray(crons)) throw new TypeError('the "crons" value must be an array'); return { cronPaths: crons.map(({ path }) => path).filter((path) => typeof path === 'string'), diagnostic: null }; } catch (error) { return { cronPaths: [], diagnostic: `[doc-facts] malformed vercel.json: ${error instanceof Error ? error.message : String(error)}` }; }
}
const VERCEL_FACTS = loadVercelFacts(join(ROOT, 'vercel.json'));
const NO_VERCEL_CRONS = VERCEL_FACTS.cronPaths.length > 0 ? String.raw`\bvercel\.json\b.{0,80}\b(?:does\s+not\s+have\s+(?:a\s+)?[\`"']?crons?[\`"']?\s+key|(?:has|contains)\s+no\b.{0,15}\bcrons?\b)|(?:\bvercel\.json\b.{0,80})?\bno\s+[\`"']?crons?[\`"']?\s+key\b|\bthere\s+(?:are|is)\s+no\s+\`?vercel\.json\`?\s+crons?\b` : '(?!)';
/**
 * A line containing any of these is exempt. Two categories:
 * historical framing ("superseded"), and lines that assert the CORRECT fact by
 * negation ("never `db push`") — those are the fix, not the drift.
 */
export const ALLOW_MARKERS = [
  'historical',
  'Historical',
  'superseded',
  'Superseded',
  'no longer',
  'reintroduce',
  'does not exist',
  'do not exist',
  'deprecated',
  'Deprecated',
  'was retired',
  'used to',
  'check-doc-facts',
  'zero source files',
  'Not Supabase',
  'not ad-hoc',
  'Do not use',
  'Do not run',
  'do **not** run',
  'Do **not**',
  'never used',
  'was never',
];

export const RULES = [
  {
    id: 'db-push',
    pattern: /\bdb push\b/,
    message:
      '`db push` is not the schema apply path. scripts/build.mjs runs `prisma migrate deploy` (issue #89, closed 2026-07-22).',
  },
  {
    id: 'api-secret-key',
    pattern: /\bAPI_SECRET_KEY\b/,
    message:
      'API_SECRET_KEY does not exist in any source file. The production-critical secret is SECRETS_ENCRYPTION_KEY.',
  },
  {
    id: 'supabase',
    pattern: /\bSupabase\b/i,
    message:
      'ConferenceOS runs on Neon Postgres. Supabase was never used; `grep -ri supabase src scripts prisma` returns nothing.',
  },
  {
    id: 'localhost-3000',
    pattern: /localhost:3000\b/,
    message:
      '`npm run dev` binds port 3111 (package.json). Port 3000 sends readers and webhook forwarders to a dead port.',
  },
  {
    id: 'no-migrations-dir',
    pattern: /no migrations dir|No `?prisma\/migrations\/?`? dir|migrations dir (does not|doesn't) exist/i,
    message:
      '`prisma/migrations/` exists and holds the committed schema history (67 entries as of 2026-07-27). It is the source of truth for schema replay.',
  },
  {
    id: 'guarded-schema-push',
    pattern: /guarded (schema )?push|schema push/i,
    message:
      'There is no "guarded schema push". scripts/build.mjs gates additive drift and then applies committed migrations with `prisma migrate deploy`.',
  },
  {
    id: 'mcp-read-only',
    pattern: /MCP (server|surface) is read-only|read-only MCP/i,
    message:
      'The MCP surface is not read-only. Write tools are registered in src/lib/mcp-server.ts; the key’s mcpRole bounds access (issue #102, closed).',
  },
  {
    id: 'active-work-ledger-claim',
    pattern: /claim (?:scope )?in [`]?docs\/active-work\.md|docs\/active-work\.md on `?main`? before mutating/i,
    message:
      'Live claims belong in the open PR body. docs/active-work.md is a retired historical pointer and claim lifecycle must not create commits.',
  },
  {
    id: 'main-merge-is-production',
    pattern:
      /after (?:a verified )?merge.{0,80}(?:confirm|verify).{0,40}\bProduction\b|(?:schema )?merge.{0,80}(?:apply|applies|applying).{0,40}(?:at|to) \bProduction\b|(?:apply|applies|applying).{0,40}\bProduction\b.{0,30}(?:on|after) merge/i,
    message:
      'A merge to main deploys the Integration Preview and can apply schema only to shared nonproduction. Production changes after an authorized fast-forward of release.',
  },
  {
    id: 'ignore-command-unverifiable',
    pattern:
      /Live command text is unverified|does not expose the ignore command|(?:commandForIgnoringBuildStep|projects API|conference-os-ata|conference-os-demo).{0,80}ignore command.{0,40}does not expose|ignore command.{0,40}does not expose.{0,80}(?:commandForIgnoringBuildStep|projects API|conference-os-ata|conference-os-demo)/i,
    message:
      'commandForIgnoringBuildStep is on GET /v9/projects/{id}. The ignore command is readable and writable via the projects API (#1477).',
  },
  {
    id: 'vercel-env-ignore-unexposed',
    pattern:
      /VERCEL_ENV.{0,50}unset.{0,50}silently skips Production|without system environment variables.{0,80}VERCEL_ENV.{0,80}(?:silently skips Production|conference-os-ata|conference-os-demo|commandForIgnoringBuildStep|projects API)|(?:conference-os-ata|conference-os-demo|commandForIgnoringBuildStep|projects API).{0,80}without system environment variables.{0,80}VERCEL_ENV/i,
    message:
      'autoExposeSystemEnvs is true on conference-os-ata and conference-os-demo. The VERCEL_ENV-unset silent-skip concern does not apply (#1477).',
  },
  { id: 'cron-ownership', multiline: true, clauseScoped: true, linePattern: /\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:also )?(?:a )?daily Inngest function\b/i, lineAllowPattern: /\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:is\s+(?:not(?:\s+also)?|also\s+not)|isn['’]t(?:\s+also)?|not|also\s+not)\s+(?:(?:a|the)\s+)?daily Inngest function\b|\bdo not describe\b.{0,60}\b(?:Meetup sync|meetup\/sync)\b.{0,30}\bas\s+(?:a\s+)?daily Inngest function\b/i, pattern: new RegExp(`${NO_VERCEL_CRONS}|\\bscheduled (?:work|jobs?) (?:runs?|is run) (?:only )?(?:on|through|by) \\**Inngest\\b|\\ball (?:scheduled (?:work|jobs?)|crons?)\\b.{0,40}\\bInngest\\b|\\bInngest\\b.{0,30}\\b(?:handles?|owns?|runs?)\\b.{0,20}\\b(?:all|every)\\b.{0,30}\\b(?:scheduled (?:work|jobs?)|crons?)\\b`, 'i'), allowPattern: /\b(?:not all\b[^.;\n]{0,100}\bInngest|Inngest\b[^.;\n]{0,30}\b(?:does not|doesn['’]t)\b|all (?:scheduled (?:work|jobs?)|crons?) (?:is|are)(?:\s+not|n['’]t)\b[^.;\n]{0,30}\bInngest|scheduled (?:work|jobs?)\b[^.;\n]{0,100}\bInngest\b[^.;\n]{0,100}\band (?:on )?Vercel Cron)\b/i, message: 'vercel.json owns configured Meetup cron paths while Inngest owns other scheduled jobs; neither exclusive ownership claim is accurate.' },
];
export const DOCUMENTATION_RULES = [
  { id: 'documentation-admin-tree', pattern: /(?:src\/app\/)?\(admin\)\/admin\//, message: 'The organizer application lives under src/app/(admin)/organizer/. The retired admin tree never existed in the current repository.' },
  { id: 'documentation-middleware-routes', multiline: true, pattern: /\bmiddleware\b[^.;\n]{0,140}\b(?:protects?|guards?|handles?)\b[^.;\n]{0,100}(?<!\/api)\/admin\b|(?<!\/api)\/admin\b[^.;\n]{0,100}\b(?:is|are)\s+(?:protected|guarded|handled)\s+by\s+(?:the\s+)?middleware\b/i, allowPattern: /\bmiddleware\b[^.;\n]{0,140}(?:(?:\b(?:never|no longer)\s+(?:protects?|guards?|handles?)\b|\b(?:does not|doesn't)\s+(?:protect|guard|handle)\b|\bstopped\s+(?:protecting|guarding|handling)\b)[^.;\n]{0,100}(?<!\/api)\/admin\b|\bnot\s+`?(?<!\/api)\/admin\b)/i, message: 'The current middleware protects /organizer and role portals through src/lib/middleware/routes.ts; it does not use the retired /admin description.' },
  { id: 'documentation-networking-profile', pattern: /\bNetworkingProfile\b/, message: 'NetworkingProfile is not a Prisma model, so DOCUMENTATION.md must not describe it or claim schema relationships to it.' },
  { id: 'documentation-schema-facts', pattern: /`sold`.{0,50}[Ii]ncremented on purchase|`espTagId`.{0,50}(?:[Tt]ag )?[Aa]pplied in ESP on purchase|`reviewedBy`.{0,50}Clerk user ID of reviewer|`keyHash`.{0,50}SHA-256|\bdirection\b.{0,50}[`"']?push[`"']?.{0,20}[`"']?pull\b|\brecordType\b.{0,50}[`"']?registration\b|\bstatus\b.{0,50}[`"']?success[`"']?.{0,20}[`"']?failed\b|\bdiscountCodeId\b.{0,50}[Aa]ssigned on approval\b/, message: 'DOCUMENTATION.md points to prisma/schema.prisma; these known stale security, purchase, and ESP-enum claims must not be restored.' },
]; export const FILE_RULES = new Map([['DOCUMENTATION.md', { rules: [...RULES, ...DOCUMENTATION_RULES], honorExemptions: false }]]);

/**
 * Scanned paths: first-party docs, plus the two automated sources that were
 * caught reproducing a retired fact into PR comments and generated STATUS.
 *
 * NOT scanned, deliberately:
 * - `.agents/skills/**` and `plugins/**` — vendored or separately-owned.
 * - `.github/workflows/**` generally — CI runs `npm start` (`next start`,
 *   port 3000), so `localhost:3000` there is CORRECT. Only `npm run dev` binds
 *   3111. `pr-risk-triage.yml` is included by explicit path because it posts
 *   prose to humans.
 * - `docs/archive/**` — historical by definition.
 */
const SCAN_DIRS = ['docs'];
const SCAN_ROOT_FILES = [
  'README.md',
  'ARCHITECTURE.md',
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'AUTHORSHIP.md',
  'DOCUMENTATION.md',
  'FEATURES.md',
  'GETTING_STARTED.md',
];
const SCAN_EXTRA_FILES = [
  'scripts/generate-status.mjs',
  '.github/workflows/pr-risk-triage.yml',
];

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.vercel', 'archive']);

const SCAN_EXTENSIONS = ['.md', '.yml', '.yaml', '.mjs'];

/** Files exempt because they define or test the rules themselves. */
const SELF_EXEMPT = new Set([
  'scripts/check-doc-facts.mjs',
  'scripts/check-doc-facts.test.mjs',
]);

/**
 * Known debt: files that still assert a retired fact but are locked by an
 * in-flight PR, so #776 could not edit them without a merge conflict. Reported
 * every run, never fatal.
 *
 * Delete an entry the moment its PR merges — the entry is the reminder. An
 * empty map means the guard is fully enforcing.
 */
export const KNOWN_DEBT = new Map([
]);

export function isExempt(line) {
  return ALLOW_MARKERS.some((marker) => line.includes(marker));
}

const HISTORICAL_MARKERS = ['historical', 'Historical', 'superseded', 'Superseded'];
const CLAIM_BOUNDARIES = /[.!?;](?=[)\]}>'"’”]*(?:\s|$))|,(?=\s+(?:and|but)\b)|\bbut\b(?=\s|$)|\|+|\u001e+|\r?\n(?=[^\S\r\n]*\r?\n|(?: {4}|\t)| {0,3}(?:(?:#{1,6}|[-+*]|\d+[.)])\s|>+\s?|(?:`{3,}|~{3,}))|\u001e)/gi;

function boundaryText(text) {
  const spaces = (value) => value.replace(/[^\r\n]/g, ' ');
  const boundary = (value) => value.replace(/[^\r\n]/g, '\u001e');
  return text
    .replace(/^ {0,3}#{1,6}(?:[ \t]+[^\r\n]*|[ \t]*)\r?\n/gm, (heading) =>
      heading.replace(/\r?\n$/, (ending) => '\u001e'.repeat(ending.length)))
    .replace(/^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/gm, boundary)
    .replace(/(`+)[^`\r\n]+?\1/g, spaces)
    .replace(/<\/?p\b[^>]*>|<br\b[^>]*>/gi, boundary)
    .replace(/<\/?(?:a|b|i|s|em|strong|del|code|span|ins|kbd|mark|strike)\b[^>]*>/gi, spaces)
    .replace(/&(?:nbsp|thinsp|ensp|emsp|#0*(?:32|160)|#x0*(?:20|a0));/gi, spaces)
    .replace(/]\([^\r\n)]*\)/g, spaces)
    .replace(/(?<=[.!?;])\[[^\]\r\n]+]/g, spaces)
    .replace(/[\*_~]/g, ' ');
}

function masksHistoricalClaim(claim) {
  return HISTORICAL_MARKERS.some((marker) => claim.includes(marker));
}

function startsWithCorrection(claim) {
  const renderedStart = claim
    .replace(/<\/?(?:a|b|i|s|em|strong|del|span|ins|kbd|mark|strike)\b[^>]*>/gi, ' ')
    .replace(/[\*_~]/g, ' ')
    .replace(/^\s*(?:(?:\*+|_+|~+|`+|[)\]}>'"’”])+|<\/(?:a|b|i|s|em|strong|del|code|span|ins|kbd|mark|strike)\b[^>]*>\s*)+/i, '')
    .trimStart();
  return /^(?:(?:and|but)\s+)?do\s+not\s+(?:replace|reintroduce)\b[^\r\n]{0,160}\b(?:prisma\s+)?db\s+push\b/i.test(renderedStart);
}

function maskScopedClaims(text, shouldMask) {
  let start = 0;
  let masked = '';

  const renderedBoundaries = boundaryText(text);
  for (const boundary of renderedBoundaries.matchAll(CLAIM_BOUNDARIES)) {
    if (boundary[0] === '.' && /(?:\be\.g|\bi\.e|\bvs)\.$/i.test(renderedBoundaries.slice(Math.max(0, boundary.index - 4), boundary.index + 1))) continue;
    const end = boundary.index + boundary[0].length;
    const claim = text.slice(start, end);
    const sourceBoundary = text.slice(end - boundary[0].length, end);
    masked += shouldMask(claim)
      ? `${claim.slice(0, -boundary[0].length).replace(/[^\r\n]/g, ' ')}${sourceBoundary}`
      : claim;
    start = end;
  }

  const claim = text.slice(start);
  return masked + (shouldMask(claim) ? claim.replace(/[^\r\n]/g, ' ') : claim);
}

function maskExemptClaims(text) {
  const sourceLines = text.split('\n');
  return maskScopedClaims(text, masksHistoricalClaim)
    .split('\n')
    .map((line, index) => masksHistoricalClaim(sourceLines[index])
      ? maskScopedClaims(line, startsWithCorrection)
      : line)
    .join('\n');
}

export function matchesRule(rule, current, next, nextExempt) {
  const normalize = (candidate) => {
    if (!rule.clauseScoped) return candidate.replace(/\*\*|__/g, '');
    let rendered = candidate;
    let previous;
    do {
      previous = rendered;
      rendered = rendered
        .replace(/<br\b[^>]*>/gi, ' ')
        .replace(/<\/?(?:a|b|i|s|em|strong|del|code|span|ins|kbd|mark|strike)\b[^>]*>/gi, '')
        .replace(/&(?:nbsp|thinsp|ensp|emsp|#0*(?:32|160)|#x0*(?:20|a0));/gi, ' ')
        .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)]\[[^\]]*]/g, '$1')
        .replace(/\[([^\]\n]+)](?![([])/g, '$1')
        .replace(/(\*{1,3}|~~|`)(.+?)\1/g, '$2')
        .replace(/(?<!\w)(_{1,3})(.+?)\1(?!\w)/g, '$2');
    } while (rendered !== previous);
    return rendered.replace(/\s+/g, ' ');
  };
  const splitClauses = (candidate) => {
    const normalized = normalize(candidate);
    let withoutAppositives = normalized;
    let previous;
    do {
      previous = withoutAppositives;
      withoutAppositives = withoutAppositives
        .replace(/\((?!\s*(?:and|but)\b)[^()]*\)/gi, ' ')
        .replace(/,\s*(?:including|which|who)\b[^,]*,\s*/gi, ' ');
    } while (withoutAppositives !== previous);
    const split = (rendered) => {
      const parts = rendered
        .replace(/\s+(and|but)\s*,\s*/gi, '\u001f$1 ')
        .replace(/\((and|but)\s*,\s*/gi, '\u001f$1 ')
        .replace(/(?<=[.;!?])(?:\s+|$)|(?<=:)\s+|(?:,|\()\s*|(?:[–—]|\s-\s*)\s*|\s+\/\s+|\|/g, '\u001f')
        .replace(/\s+(and|but)\s+/gi, '\u001f$1 ')
        .split('\u001f')
        .map((clause) => clause.trim().replace(/\)(?=[.!?]*$)/g, '').trim())
        .filter(Boolean);
      for (let index = 0; index < parts.length - 1; index += 1) {
        if (/^scheduled (?:work|jobs?) (?:runs?|is run) (?:on|through|by) Inngest[.:]?$/i.test(parts[index]) && /^and,?\s+(?:on )?Vercel Cron(?: for Meetup sync)?\.?$/i.test(parts[index + 1])) parts.splice(index, 2, `${parts[index]} ${parts[index + 1]}`);
      }
      return parts.map((clause) => clause.replace(/^(?:and|but),?\s+/i, ''));
    };
    return [...new Set([normalized, withoutAppositives].flatMap(split))];
  };
  const clauses = (candidate) => rule.clauseScoped ? splitClauses(candidate) : [candidate];
  const lineClauses = (candidate) => {
    if (!rule.clauseScoped) return [candidate];
    let meetupSeen = false;
    return splitClauses(candidate).map((clause) => {
      const normalized = normalize(clause).trim();
      const hasMeetup = /\b(?:Meetup sync|meetup\/sync)\b/i.test(normalized);
      const inheritsMeetup = meetupSeen && /^(?:(?:is(?:\s+not|n['’]t)?)(?:\s+(?:also|still|currently))?|also(?:\s+not)?|not)?\s*(?:(?:a|the)\s+)?daily\s+Inngest\s+function[.!?]?$/i.test(normalized);
      if (hasMeetup) meetupSeen = true;
      return inheritsMeetup ? `Meetup sync ${clause}` : clause;
    });
  };
  const violates = (candidate) => lineClauses(candidate).some((clause) => { const normalizedClause = normalize(clause); return rule.linePattern?.test(normalizedClause) && !rule.lineAllowPattern?.test(normalizedClause); }) || clauses(candidate).some((clause) => { const normalizedClause = normalize(clause); return rule.pattern.test(normalizedClause) && !rule.allowPattern?.test(normalizedClause); });
  if (violates(current)) return true;
  if (!rule.multiline || !next || nextExempt || violates(next)) return false; return violates(`${current} ${next}`); }
export function scanText(text, rules = RULES, { honorExemptions = true } = {}) {
  const violations = [];
  const sourceLines = text.split('\n');
  const lines = (honorExemptions ? maskExemptClaims(text) : text).split('\n');
  for (const [index, line] of lines.entries()) {
    const stripped = line.replace(/^\s*>\s?/, '');
    if (honorExemptions && isExempt(stripped) && !masksHistoricalClaim(sourceLines[index] ?? '')) continue;
    const nextLine = lines[index + 1] ?? '';
    const nextStripped = nextLine.replace(/^\s*>\s?/, '');
    for (const rule of rules) {
      if (rule.enabled === false) continue;
      const nextLineExempt = honorExemptions && isExempt(nextStripped);
      if (matchesRule(rule, stripped, nextStripped, nextLineExempt)) {
        violations.push({
          line: index + 1,
          ruleId: rule.id,
          message: rule.message,
          text: sourceLines[index].trim().slice(0, 120),
        });
      }
    }
  }
  return violations;
}

export const formatSuccessMessage = () => `[doc-facts] OK — ${RULES.filter((rule) => rule.enabled !== false).length} rules, no retired facts reasserted.`;
function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      yield* walk(full);
    } else if (SCAN_EXTENSIONS.some((ext) => entry.endsWith(ext))) {
      yield full;
    }
  }
}

function* targets() {
  for (const dir of SCAN_DIRS) yield* walk(join(ROOT, dir));
  for (const f of [...SCAN_ROOT_FILES, ...SCAN_EXTRA_FILES]) yield join(ROOT, f);
}

function main() {
  const failures = [];
  const deferred = [];
  if (VERCEL_FACTS.diagnostic) failures.push({ file: 'vercel.json', line: 1, ruleId: 'vercel-config', message: VERCEL_FACTS.diagnostic, text: '' });
  for (const file of targets()) {
    const rel = relative(ROOT, file);
    if (SELF_EXEMPT.has(rel)) continue;
    const text = readOptionalText(file); if (text === null) continue;
    const config = FILE_RULES.get(rel) ?? { rules: RULES, honorExemptions: true };
    for (const violation of scanText(text, config.rules, { honorExemptions: config.honorExemptions })) {
      const debt = KNOWN_DEBT.get(rel);
      if (debt) {
        deferred.push({ file: rel, owner: debt, ...violation });
      } else {
        failures.push({ file: rel, ...violation });
      }
    }
  }

  if (deferred.length > 0) {
    console.log(
      `[doc-facts] ${deferred.length} known-debt occurrence(s) in ${KNOWN_DEBT.size} locked file(s) — not fatal:`
    );
    for (const d of deferred) {
      console.log(`    ${d.file}:${d.line}  (${d.owner})  [${d.ruleId}]`);
    }
    console.log('  Remove the KNOWN_DEBT entry when its PR merges.\n');
  }

  if (failures.length === 0) {
    console.log(formatSuccessMessage());
    return;
  }

  console.error(`[doc-facts] ${failures.length} retired fact(s) reasserted:\n`);
  const byRule = new Map();
  for (const f of failures) {
    if (!byRule.has(f.ruleId)) byRule.set(f.ruleId, []);
    byRule.get(f.ruleId).push(f);
  }
  for (const [ruleId, items] of byRule) {
    console.error(`  ${ruleId}: ${items[0].message}`);
    for (const item of items) {
      console.error(`    ${item.file}:${item.line}  ${item.text}`);
    }
    console.error('');
  }
  console.error(
    'Fix the text, or mark it as deliberate historical context using one of:\n  ' +
      ALLOW_MARKERS.slice(0, 8).join(', ') +
      '\nSee docs/README.md for the precedence rule.'
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  main();
}
