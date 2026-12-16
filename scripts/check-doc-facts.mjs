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
const CRON_OWNERSHIP_PATTERNS = [
  { pattern: new RegExp(NO_VERCEL_CRONS, 'i') },
  { pattern: /\bscheduled (?:work|jobs?) (?:runs?|is run) only (?:on|through|by) \**Inngest\b/i, honorAllowance: false },
  { pattern: /\bscheduled (?:work|jobs?) (?:runs?|is run) (?:on|through|by) \**Inngest\b/i },
  { pattern: /\b(?:all|every) (?:scheduled (?:work|jobs?)|crons?)\b.{0,40}\bInngest\b/i },
  /\bInngest\b.{0,30}\b(?:handles?|owns?|runs?)\b.{0,20}\b(?:all|every)\b.{0,30}\b(?:scheduled (?:work|jobs?)|crons?)\b/i,
].map((entry) => entry instanceof RegExp ? { pattern: entry } : entry);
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
  { id: 'cron-ownership', multiline: true, clauseScoped: true, linePattern: /\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:is\s+)?(?:also\s+)?(?:(?:a|the)\s+)?daily Inngest function\b/i, lineAllowPattern: /\b(?:do not|never|not|false that)\b[^.;!?]{0,100}\b(?:Meetup sync|meetup\/sync)\b[^.;!?]{0,60}\bdaily Inngest function\b|\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:is\s+(?:not(?:\s+also)?|also\s+not)|isn['’]t(?:\s+also)?|not|also\s+not)\s+(?:(?:a|the)\s+)?daily Inngest function\b/i, pattern: CRON_OWNERSHIP_PATTERNS[0].pattern, patterns: CRON_OWNERSHIP_PATTERNS, allowPattern: /\b(?:not|never|false that|do not|should never claim)\b[^,;:()—–.!?]{0,100}\b(?:all|every) (?:scheduled (?:work|jobs?)|crons?)\b[^,;:()—–.!?]{0,40}?\bInngest\b|\bInngest\b[^,;:()—–.!?]{0,30}\b(?:does not|doesn['’]t)\s+(?:handle|own|run)s?\s+(?:all|every)\b[^,;:()—–.!?]{0,30}?\b(?:scheduled (?:work|jobs?)|crons?)\b|\b(?:all|every) (?:scheduled (?:work|jobs?)|crons?) (?:is|are)(?:\s+not|n['’]t)\b[^,;:()—–.!?]{0,30}?\bInngest\b|(?<!\bAll )(?<!\bEvery )\bscheduled (?:work|jobs?)\b[^.;!?]{0,100}\bInngest\b(?![^.;!?]{0,100}\b(?:all|every)\b)[^.;!?]{0,100}(?:\band,?\s+(?:on\s+)?Vercel Cron\s+for Meetup sync\b|\b(?:and,?\s+(?:on\s+)?Vercel Cron|but\s+(?:for Meetup sync\s+)?Vercel Cron)\b[^,;:—–.!?]{0,40}\b(?:is used|runs?|handles?|owns?|triggers?)\b)|\bscheduled (?:work|jobs?)\s+(?:runs?|is run)\s+(?:on|through|by)\s+Inngest\s+for reminders(?:,\s*not Vercel Cron)?(?=\s*(?:[.;!?]|$))|\bscheduled (?:work|jobs?)\s+(?:runs?|is run)\s+(?:on|through|by)\s+Inngest,?\s*(?:which|who)\s+(?:is|was)\b[^,]*,?\s+for reminders(?=\s*(?:[.;!?]|$))/i, message: 'vercel.json owns configured Meetup cron paths while Inngest owns other scheduled jobs; neither exclusive ownership claim is accurate.' },
];
export const DOCUMENTATION_RULES = [
  { id: 'documentation-admin-tree', pattern: /(?:src\/app\/)?\(admin\)\/admin\//, message: 'The organizer application lives under src/app/(admin)/organizer/. The retired admin tree never existed in the current repository.' },
  { id: 'documentation-middleware-routes', multiline: true, clauseScoped: true, allowanceScope: 'predicate', pattern: /\bmiddleware\b[^;\n]{0,140}\b(?:protects?|guards?|handles?)\b[^;\n]{0,100}(?<!\/api)\/admin\b(?!\s+(?:path\s+)?redirects?\b)|(?<!\/api)\/admin\b[^;\n]{0,100}\b(?:(?:is|are)\s+)?(?:protected|guarded|handled)\s+(?:by\s+)?(?:the\s+)?middleware\b|\b(?:protected|guarded|handled)\s+by\s+(?:the\s+)?middleware\b[^;\n]{0,100}(?<!\/api)\/admin\b(?!\s+(?:path\s+)?redirects?\b)/i, allowPattern: /\bmiddleware\b[^;\n]{0,140}(?:(?:\b(?:never|no longer)\s+(?:protects?|guards?|handles?)\b|\b(?:does not|doesn't)\s+(?:protect|guard|handle)\b|\bstopped\s+(?:protecting|guarding|handling)\b)[^;\n]{0,100}(?<!\/api)\/admin\b|\b(?:not|never|no longer)\s+(?:(?:the|an?)\s+)?(?<!\/api)\/admin\b)|(?<!\/api)\/admin\b[^;\n]{0,100}\b(?:is|are)\s+(?:not|never)\s+(?:protected|guarded|handled)\s+by\s+(?:the\s+)?middleware\b/i, message: 'The current middleware protects /organizer and role portals through src/lib/middleware/routes.ts; it does not use the retired /admin description.' },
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

const REGEX_CACHE = new WeakMap();
const RULE_MATCHER_CACHE = new WeakMap();
const compiledRegex = (pattern) => {
  if (!pattern) return null;
  let compiled = REGEX_CACHE.get(pattern);
  if (!compiled) {
    compiled = new RegExp(pattern.source, `${pattern.flags.replace(/[gy]/g, '')}g`);
    REGEX_CACHE.set(pattern, compiled);
  }
  return compiled;
};
const compiledRule = (rule) => {
  let compiled = RULE_MATCHER_CACHE.get(rule);
  if (compiled) return compiled;
  const patterns = (rule.patterns ?? [{ pattern: rule.pattern }]).map(({ pattern, honorAllowance = true }) => ({ matcher: compiledRegex(pattern), honorAllowance }));
  compiled = { patterns, allowance: compiledRegex(rule.allowPattern), line: compiledRegex(rule.linePattern), lineAllowance: compiledRegex(rule.lineAllowPattern) };
  RULE_MATCHER_CACHE.set(rule, compiled);
  return compiled;
};
const normalizeRendered = (candidate) => {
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
const splitRanges = (text, boundary) => {
  const ranges = [];
  let start = 0;
  boundary.lastIndex = 0;
  for (let match = boundary.exec(text); match; match = boundary.exec(text)) {
    if (match.index > start) ranges.push({ start, end: match.index, text: text.slice(start, match.index).trim() });
    start = boundary.lastIndex;
  }
  if (start < text.length) ranges.push({ start, end: text.length, text: text.slice(start).trim() });
  return ranges.filter(({ text: part }) => part);
};
const semanticScopes = (candidate) => {
  const normalized = normalizeRendered(candidate);
  const isCitation = (content) => /^\s*see\b/i.test(content) || /^\s*`?[\w./-]+\.(?:mdx?|mjs|tsx?|jsx?|json|ya?ml|prisma)(?::\d+(?:-\d+)?)?`?(?:\s+at\s+\S+)?\s*$/i.test(content);
  let flattened = normalized;
  let hasCitation = false;
  let previous;
  do {
    previous = flattened;
    flattened = flattened.replace(/\(([^()]*)\)/g, (_match, content) => {
      if (isCitation(content)) { hasCitation = true; return ' '; }
      return ` ${content} `;
    });
  } while (flattened !== previous);
  flattened = flattened.replace(/\s+/g, ' ');
  const unbalanced = (normalized.match(/\(/g)?.length ?? 0) !== (normalized.match(/\)/g)?.length ?? 0);
  const appositivesJoined = flattened.replace(/,\s*((?:which|who|including)\b[^,]*),/gi, ' $1 ').replace(/\s+/g, ' ');
  const variants = [...new Set(unbalanced ? [normalized] : hasCitation ? [flattened] : [normalized, flattened, appositivesJoined])];
  const scopes = [];
  const seen = new Set();
  for (const variant of variants) {
    const sentences = splitRanges(variant, /[.!?](?:["'”’)}\]]*)?(?=\s+|$)|\s+\/\s+|\|/g);
    let meetupSeen = false;
    for (const sentence of sentences) {
      let middlewarePredicate = null;
      let middlewareSubject = null;
      const predicates = splitRanges(sentence.text, /,\s*|;\s*|:\s*|\s+[—–]\s*|\s+-\s+|\s+(?:and|but)\s*,?\s*|[()]/gi);
      for (const predicate of predicates) {
        const text = predicate.text.replace(/^(?:and|but),?\s+/i, '').trim();
        const start = predicate.start + predicate.text.indexOf(text);
        const scope = { text, context: sentence.text, start, end: start + text.length };
        const key = `${scope.context}\u001f${scope.start}\u001f${scope.end}\u001f${scope.text}`;
        if (!seen.has(key)) { seen.add(key); scopes.push(scope); }
        if (/^\s*(?:the\s+)?middleware\s*$/i.test(text)) middlewareSubject = text;
        if (/\bmiddleware\b[^,;:—–]{0,100}\b(?:protects?|guards?|handles?|protected|guarded|handled)\b|\b(?:protected|guarded|handled)\b[^,;:—–]{0,100}\bmiddleware\b/i.test(text)) middlewarePredicate = text;
        else if (middlewareSubject && /\b(?:protects?|guards?|handles?)\b/i.test(text)) {
          middlewarePredicate = `${middlewareSubject} ${text}`;
          scopes.push({ text: middlewarePredicate, context: middlewarePredicate, start: 0, end: middlewarePredicate.length });
        }
        else if (middlewarePredicate && /(?<!\/api)\/admin\b/i.test(text) && !/\b(?:redirects?|is|are|protects?|guards?|handles?)\b/i.test(text)) scopes.push({ text: `${middlewarePredicate} ${text}`, context: `${middlewarePredicate} ${text}`, start: 0, end: middlewarePredicate.length + text.length + 1 });
        const hasMeetup = /\b(?:Meetup sync|meetup\/sync)\b/i.test(text);
        const inheritsMeetup = meetupSeen && /^(?:(?:is(?:\s+not|n['’]t)?)(?:\s+(?:also|still|currently))?|also(?:\s+not)?|not)?\s*(?:(?:a|the)\s+)?daily\s+Inngest\s+function[.!?]?$/i.test(text);
        if (hasMeetup) meetupSeen = true;
        if (inheritsMeetup) scopes.push({ text: `Meetup sync ${text}`, context: `Meetup sync ${text}`, start: 0, end: text.length + 12 });
      }
    }
  }
  return scopes;
};
const overlapsAllowance = (matcher, context, start, end) => {
  if (!matcher) return false;
  matcher.lastIndex = 0;
  for (let match = matcher.exec(context); match; match = matcher.exec(context)) {
    const allowanceEnd = match.index + match[0].length;
    if (match.index < end && allowanceEnd > start) return true;
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return false;
};
const hasUnallowedMatch = (matcher, allowance, scope) => {
  if (!matcher) return false;
  matcher.lastIndex = 0;
  for (let match = matcher.exec(scope.text); match; match = matcher.exec(scope.text)) {
    const start = scope.start + match.index;
    const end = start + match[0].length;
    if (!overlapsAllowance(allowance, scope.context, start, end)) return true;
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return false;
};
export function matchesRule(rule, current, next, nextExempt, scopeCache = new Map()) {
  const compiled = compiledRule(rule);
  const violates = (candidate) => {
    if (!rule.clauseScoped) return hasUnallowedMatch(compiled.patterns[0].matcher, compiled.allowance, { text: candidate.replace(/\*\*|__/g, ''), context: candidate, start: 0, end: candidate.length });
    let scopes = scopeCache.get(candidate);
    if (!scopes) {
      scopes = semanticScopes(candidate);
      scopeCache.set(candidate, scopes);
    }
    return scopes.some((scope) => {
      const allowanceScope = rule.allowanceScope === 'predicate' ? { ...scope, context: scope.text, start: 0, end: scope.text.length } : scope;
      return hasUnallowedMatch(compiled.line, compiled.lineAllowance, scope) || compiled.patterns.some(({ matcher, honorAllowance }) => hasUnallowedMatch(matcher, honorAllowance ? compiled.allowance : null, allowanceScope));
    });
  };
  if (violates(current)) return true;
  if (!rule.multiline || !next || nextExempt || violates(next)) return false;
  return violates(`${current} ${next}`);
}
export function scanText(text, rules = RULES, { honorExemptions = true } = {}) {
  const violations = [];
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (honorExemptions && isExempt(line)) continue;
    const stripped = line.replace(/^\s*>\s?/, '');
    const nextLine = lines[index + 1] ?? '';
    const nextStripped = nextLine.replace(/^\s*>\s?/, '');
    const scopeCache = new Map();
    for (const rule of rules) {
      if (rule.enabled === false) continue;
      const nextLineExempt = honorExemptions && isExempt(nextLine);
      if (matchesRule(rule, stripped, nextStripped, nextLineExempt, scopeCache)) {
        violations.push({
          line: index + 1,
          ruleId: rule.id,
          message: rule.message,
          text: line.trim().slice(0, 120),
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
