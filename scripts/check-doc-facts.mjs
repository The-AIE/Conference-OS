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
  { pattern: /\bscheduled (?:work|jobs?) (?:runs?|is run) only (?:on|through|by) \**Inngest\b/i },
  { pattern: /\bscheduled (?:work|jobs?) (?:runs?|is run) (?:on|through|by) \**Inngest\b/i },
  { pattern: /\b(?:all|every) (?:scheduled (?:work|jobs?)|crons?)\b.{0,40}\bInngest\b/i },
  /\bInngest\b.{0,30}\b(?:handles?|owns?|runs?)\b.{0,20}\b(?:all|every)\b.{0,30}\b(?:scheduled (?:work|jobs?)|crons?)\b/i,
].map((entry) => entry instanceof RegExp ? { pattern: entry } : entry);
const CRON_OWNERSHIP_ALLOW_PATTERN = /\b(?:(?:it\s+(?:is\s+)?false|(?:the\s+)?docs?\s+should\s+never\s+claim|do\s+not\s+claim)(?:\s+that)?\s+(?:(?:all|every)\s+(?:scheduled\s+(?:work|jobs?)|crons?)|scheduled\s+(?:work|jobs?)\s+(?:runs?|is run)\s+only)|(?:not|never)\s+(?:all|every)\s+(?:scheduled\s+(?:work|jobs?)|crons?)\b[^,;:()—–.!?]{0,40}?\bInngest\b|Inngest\b[^,;:()—–.!?]{0,30}\b(?:does not|doesn['’]t)\s+(?:handle|own|run)s?\s+(?:all|every)\b[^,;:()—–.!?]{0,30}?\b(?:scheduled\s+(?:work|jobs?)|crons?)\b|(?:all|every)\s+(?:scheduled\s+(?:work|jobs?)|crons?)\s+(?:(?:is|are)(?:\s+not|n['’]t)|(?:does|do)\s+not\s+run)\b[^,;:()—–.!?]{0,30}?\bInngest\b)|(?<!\bAll )(?<!\bEvery )\bscheduled (?:work|jobs?)\b[^.;!?]{0,100}\bInngest\b(?![^.;!?]{0,100}\b(?:all|every)\b)[^.;!?]{0,100}(?:\band,?\s+(?:on\s+)?Vercel Cron\s+for Meetup sync\b|\b(?:and,?\s+(?:on\s+)?Vercel Cron|but\s+(?:for Meetup sync\s+)?Vercel Cron)\b[^,;:—–.!?]{0,40}\b(?:is used|runs?|handles?|owns?|triggers?)\b)|\bscheduled (?:work|jobs?)\s+(?:runs?|is run)\s+(?:on|through|by)\s+Inngest\s+for reminders(?:,\s*not Vercel Cron)?(?=\s*(?:[.;!?]|$))|\bscheduled (?:work|jobs?)\s+(?:runs?|is run)\s+(?:on|through|by)\s+Inngest,?\s*(?:which|who)\s+(?:is|was)\b[^,]*,?\s+for reminders(?=\s*(?:[.;!?]|$))/i;
const MEETUP_OWNERSHIP_ALLOW_PATTERN = /\b(?:do not|never)\s+(?:describe|claim|say)\s+(?:the\s+)?(?:Meetup sync|meetup\/sync)\b(?:\s+as|\s+is)?\s+(?:(?:a|the)\s+)?daily Inngest function\b|\bfalse that\s+(?:the\s+)?(?:Meetup sync|meetup\/sync)\b\s+(?:is\s+)?(?:(?:a|the)\s+)?daily Inngest function\b|\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:is\s+(?:not(?:\s+also)?|also\s+not)|isn['’]t(?:\s+also)?|not(?:\s+ever)?|never|also\s+not)\s+(?:(?:a|the)\s+)?daily Inngest function\b/i;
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
  { id: 'cron-ownership', multiline: true, clauseScoped: true, scopeBuilder: semanticScopes, matchAllowance: cronOwnershipMatchAllowance, linePattern: /\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:is\s+)?(?:also\s+)?(?:(?:a|the)\s+)?daily Inngest function\b/i, lineAllowPattern: MEETUP_OWNERSHIP_ALLOW_PATTERN, patterns: CRON_OWNERSHIP_PATTERNS, allowPattern: CRON_OWNERSHIP_ALLOW_PATTERN, message: 'vercel.json owns configured Meetup cron paths while Inngest owns other scheduled jobs; neither exclusive ownership claim is accurate.' },
];
export const DOCUMENTATION_RULES = [
  { id: 'documentation-admin-tree', pattern: /(?:src\/app\/)?\(admin\)\/admin\//, message: 'The organizer application lives under src/app/(admin)/organizer/. The retired admin tree never existed in the current repository.' },
  { id: 'documentation-middleware-routes', multiline: true, clauseScoped: true, scopeBuilder: semanticScopes, pattern: /\bmiddleware\b[^;\n]{0,140}\b(?:protects?|guards?|handles?)\b[^;\n]{0,100}(?<!\/api)\/admin\b|(?<!\/api)\/admin\b[^;\n]{0,100}\b(?:(?:is|are)\s+)?(?:protected|guarded|handled)\s+(?:by\s+)?(?:the\s+)?middleware\b|\b(?:protected|guarded|handled)\s+(?:by\s+)?(?:the\s+)?middleware\b[^;\n]{0,100}(?<!\/api)\/admin\b/i, allowPattern: /\bmiddleware\b[^;\n]{0,140}(?:(?:\b(?:never|no longer)\s+(?:protects?|guards?|handles?)\b|\b(?:does not|doesn't)\s+(?:protect|guard|handle)\b|\bstopped\s+(?:protecting|guarding|handling)\b)[^;\n]{0,100}(?<!\/api)\/admin\b|\b(?:not|never|no longer)\s+(?:(?:the|an?)\s+)?(?<!\/api)\/admin\b)|(?<!\/api)\/admin\b[^;\n]{0,100}\b(?:is|are)\s+(?:not|never)\s+(?:protected|guarded|handled)\s+by\s+(?:the\s+)?middleware\b/i, message: 'The current middleware protects /organizer and role portals through src/lib/middleware/routes.ts; it does not use the retired /admin description.' },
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
    if (match.index > start) ranges.push({ start, end: match.index, text: text.slice(start, match.index).trim(), separator: match[0] });
    start = boundary.lastIndex;
  }
  if (start < text.length) ranges.push({ start, end: text.length, text: text.slice(start).trim() });
  return ranges.filter(({ text: part }) => part);
};
const semanticSubject = (text) => {
  const match = text.match(/(?:^|\s)((?:the\s+)?(?:(?:old\s+)?(?<!\/api)\/admin\b(?:\s+(?:routes?|paths?|pages?))?|(?:all|every)\s+(?:scheduled\s+(?:work|jobs?)|crons?)|scheduled\s+(?:work|jobs?)|(?:the\s+)?(?:Meetup sync|meetup\/sync)))[\s,]*$/i);
  return match?.[1]?.trim() ?? null;
};
const isBareSubject = (text, subject) => subject !== null && text.trim().toLowerCase() === subject.toLowerCase();
const predicateSubject = (text) => {
  const match = text.match(/^\s*((?:the\s+)?(?:middleware|Inngest|(?:old\s+)?(?<!\/api)\/admin\b(?:\s+(?:routes?|paths?|pages?))?|(?:all|every)\s+(?:scheduled\s+(?:work|jobs?)|crons?)|scheduled\s+(?:work|jobs?)|(?:Meetup sync|meetup\/sync)))\b/i);
  return match?.[1]?.trim() ?? semanticSubject(text);
};
const isPredicateContinuation = (text) => /^(?:they|it|these|those)\s+\S+|^(?:also\s+)?(?:protects?|guards?|handles?|owns?|runs?)\b|^\S+\s+(?:(?:all|every)\b|(?:on|through|by|to|from|with|for|as|at|into|over|under)\b|(?<!\/api)\/admin\b)/i.test(text.trim());
const isQuantifiedOwnershipContinuation = (text) => /^(?!\s*(?:not|never|do\s+not|does\s+not)\b)\s*(?:(?:they|these|those)\s+)?(?:(?:also\s+)?(?:run|runs)\s+(?:on|through|by)\s+Inngest\b|(?:are|is)\s+(?:Inngest\b|(?:an?\s+)?Inngest\s+functions?\b))/i.test(text);
const matrixComplementSubject = (text) => {
  const complement = text.match(/^(?:it|this|that)\s+(?:is|was)\s+(?:not|never)\s+\S+\s+(.+)$/i)?.[1]?.trim();
  return complement && predicateSubject(complement) ? complement : null;
};
const addSemanticScope = (scopes, seenBySentence, text, sentence, start = 0, kind = 'predicate') => {
  const normalized = text.replace(/^(?:and|or|but|then),?\s+/i, '').trim();
  if (!normalized) return;
  const scope = { text: normalized, context: normalized, sentence: sentence.text, start: 0, sourceStart: start, kind };
  let seen = seenBySentence.get(scope.sentence);
  if (!seen) { seen = new Set(); seenBySentence.set(scope.sentence, seen); }
  const key = `${scope.sourceStart}\u001f${scope.text.length}\u001f${scope.kind}\u001f${scope.text.slice(0, 128)}`;
  if (!seen.has(key)) { seen.add(key); scopes.push(scope); }
};
function semanticScopes(candidate) {
  const normalized = normalizeRendered(candidate);
  const fileReference = String.raw`\`?[\w./-]+\.(?:mdx?|mjs|tsx?|jsx?|json|ya?ml|prisma)(?::\d+(?:-\d+)?)?\`?`;
  const isCitation = (content) => new RegExp(`^\\s*(?:see\\s+)?${fileReference}(?:\\s+at\\s+\\S+)?\\s*$`, 'i').test(content);
  const boundedClaims = [];
  let withoutParentheticals = normalized;
  let routeFragments = normalized;
  let hasCitation = false;
  let previous;
  do {
    previous = withoutParentheticals;
    withoutParentheticals = withoutParentheticals.replace(/\(([^()]*)\)/g, (_match, content) => {
      if (isCitation(content)) { hasCitation = true; return ' '; }
      if (/^\s*and,?\s+on\s+Vercel Cron\s+for\s+Meetup sync\s*$/i.test(content)) return ` ${content} `;
      boundedClaims.push(content);
      return ' ';
    });
  } while (withoutParentheticals !== previous);
  do {
    previous = routeFragments;
    routeFragments = routeFragments.replace(/\(([^()]*)\)/g, (_match, content) => {
      if (/^\s*(?:(?:the|an?|old)\s+)*(?<!\/api)\/admin(?:\s+(?:routes?|paths?|pages?))?\s*$/i.test(content)) return ` ${content} `;
      if (/^\s*and,?\s+on\s+Vercel Cron\s+for\s+Meetup sync\s*$/i.test(content)) return ` ${content} `;
      return ' ';
    });
  } while (routeFragments !== previous);
  withoutParentheticals = withoutParentheticals.replace(/\s+/g, ' ');
  routeFragments = routeFragments.replace(/\s+/g, ' ');
  const unbalanced = (normalized.match(/\(/g)?.length ?? 0) !== (normalized.match(/\)/g)?.length ?? 0);
  const variants = [...new Set(unbalanced ? [normalized] : hasCitation ? [withoutParentheticals, routeFragments, ...boundedClaims] : [normalized, withoutParentheticals, routeFragments])];
  const scopes = [];
  const seen = new Map();
  for (const variant of variants) {
    const sentences = splitRanges(variant, /[.!?](?:["'”’)}\]]*)?(?=\s+|$)|\s+\/\s+|\|/g);
    let meetupSeen = false;
    for (const sentence of sentences) {
      if (/\bmiddleware\b/i.test(sentence.text) && /\b(?:protected|guarded|handled)\b/i.test(sentence.text) && /\([^.!?]*(?:\bsee\s+)?(?:[\w./-]+\.)+(?:mdx?|mjs|tsx?|jsx?|json|ya?ml|prisma)(?::\d+(?:-\d+)?)?[^.!?]*(?<!\/api)\/admin\b/i.test(sentence.text)) {
        addSemanticScope(scopes, seen, sentence.text, sentence);
      }
      const commaParts = splitRanges(sentence.text, /,\s*/g);
      let subjectPart = null;
      for (const [partIndex, part] of commaParts.entries()) {
        const interior = part.text.replace(/^(?:which|who|including)\s+/i, '').trim();
        if (partIndex > 0) addSemanticScope(scopes, seen, interior, sentence, part.start);
        if (subjectPart && (isBareSubject(subjectPart.part.text, subjectPart.subject) || /^(?:which|who|including)\b/i.test(part.text)) && (isPredicateContinuation(interior) || isQuantifiedOwnershipContinuation(interior) || /^(?:which|who|including)\b/i.test(part.text))) {
          addSemanticScope(scopes, seen, `${subjectPart.subject} ${interior}`, sentence, subjectPart.part.start);
        }
        if (/^for\s+reminders?\b/i.test(part.text) && partIndex > 0) {
          addSemanticScope(scopes, seen, `${commaParts[partIndex - 1].text} ${part.text}`, sentence, commaParts[partIndex - 1].start);
        }
        const subject = semanticSubject(part.text);
        if (subject) subjectPart = { subject, part };
      }
      const trailingRelative = sentence.text.match(/^(.+?),\s*(?:which|who)\s+(.+)$/i);
      const reminderRelativeBase = trailingRelative && /\breminders?\b/i.test(trailingRelative[2]) && !/\b(?:Meetup sync|meetup\/sync)\b/i.test(trailingRelative[2]) ? trailingRelative[1].trim() : null;
      if (trailingRelative && /\breminders?\b/i.test(trailingRelative[2]) && !/\b(?:Meetup sync|meetup\/sync)\b/i.test(trailingRelative[2])) {
        addSemanticScope(scopes, seen, sentence.text, sentence, 0, 'relative-adjunct');
        addSemanticScope(scopes, seen, `${trailingRelative[1]} for reminders`, sentence);
      }
      let previousPredicate = null;
      let middlewarePredicate = null;
      let middlewareSubject = null;
      const predicates = splitRanges(sentence.text, /\s*,?\s+(?:(?:and|or|but|then|since|because|although|while|whereas|though|after)|as(?=\s+(?:(?:the|an?)\s+)?(?:middleware|router|(?<!\/api)\/admin\b|(?<!\/api)\/organizer\b|it\b|they\b|these\b|those\b|all\b|every\b)))\s*,?\s*|,\s*|;\s*|:\s*|\s+[—–]\s*|\s+-\s+|[()]/gi);
      for (const predicate of predicates) {
        const text = predicate.text.replace(/^(?:and|or|but|then),?\s+/i, '').trim();
        const start = predicate.start + predicate.text.indexOf(text);
        if (text !== reminderRelativeBase) addSemanticScope(scopes, seen, text, sentence, start);
        const complementSubject = matrixComplementSubject(text);
        if (complementSubject) addSemanticScope(scopes, seen, complementSubject, sentence, start + text.indexOf(complementSubject));
        if (/^\s*(?:the\s+)?middleware\s*$/i.test(text)) middlewareSubject = text;
        if (middlewareSubject && /\b(?:protects?|guards?|handles?)\b/i.test(text)) {
          addSemanticScope(scopes, seen, `${middlewareSubject} ${text}`, sentence);
          middlewareSubject = null;
        }
        if (/\bmiddleware\b/i.test(text) && /\b(?:protects?|guards?|handles?)\b/i.test(text)) middlewarePredicate = text;
        const previousSubject = previousPredicate && predicateSubject(previousPredicate.text);
        const sharesSubject = previousSubject && isPredicateContinuation(text) && (
          isBareSubject(previousPredicate.text, previousSubject) || /\b(?:and|or|but)\b|[,;:]|[—–]|\s-\s/i.test(previousPredicate.separator)
        ) && (!/^(?:all|every)\b/i.test(previousSubject) || isQuantifiedOwnershipContinuation(text));
        if (sharesSubject) {
          addSemanticScope(scopes, seen, `${previousSubject} ${text}`, sentence);
          if (/^(?:all|every)\b/i.test(previousSubject)) {
            addSemanticScope(scopes, seen, `${previousSubject} ${text.replace(/^they\s+/i, '')}`, sentence);
          }
        }
        if (middlewarePredicate && /^(?:(?:the|an?)\s+)?(?<!\/api)\/admin\b(?:\s+(?:routes?|paths?|pages?))?$/i.test(text)) {
          addSemanticScope(scopes, seen, `${middlewarePredicate} ${text}`, sentence);
        }
        const hasMeetup = /\b(?:Meetup sync|meetup\/sync)\b/i.test(text);
        const inheritsMeetup = meetupSeen && /^(?:(?:is(?:\s+not|n['’]t)?)(?:\s+(?:also|still|currently))?|also(?:\s+not)?|not)?\s*(?:(?:a|the)\s+)?daily\s+Inngest\s+function[.!?]?$/i.test(text);
        if (hasMeetup) meetupSeen = true;
        if (inheritsMeetup) addSemanticScope(scopes, seen, `Meetup sync ${text}`, sentence);
        previousPredicate = { text, separator: predicate.separator ?? '' };
      }
      if (/\bscheduled\s+(?:work|jobs?)\b/i.test(sentence.text) && /\breminders?\b/i.test(sentence.text) && /\b(?:all|every)\s+(?:other\s+)?scheduled\s+(?:work|jobs?)\b/i.test(sentence.text)) {
        addSemanticScope(scopes, seen, sentence.text, sentence);
      }
      if (/\bscheduled\s+(?:work|jobs?)\b/i.test(sentence.text) && /\breminders?\b/i.test(sentence.text) && /\b(?:Meetup sync|meetup\/sync)\b/i.test(sentence.text) && !/\bVercel Cron\b/i.test(sentence.text)) {
        addSemanticScope(scopes, seen, sentence.text, sentence);
      }
    }
  }
  return scopes;
}
const overlapsAllowance = (matcher, context, start) => {
  if (!matcher) return false;
  matcher.lastIndex = 0;
  for (let match = matcher.exec(context); match; match = matcher.exec(context)) {
    const allowanceEnd = match.index + match[0].length;
    if (match.index <= start && allowanceEnd > start) return true;
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return false;
};
const hasUnallowedMatch = (matcher, allowance, scope, semanticAllowance = null) => {
  if (!matcher) return false;
  matcher.lastIndex = 0;
  for (let match = matcher.exec(scope.text); match; match = matcher.exec(scope.text)) {
    const start = scope.start + match.index;
    const semanticDecision = semanticAllowance?.(match);
    if (semanticDecision === false || (semanticDecision !== true && !overlapsAllowance(allowance, scope.context, start))) return true;
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return false;
};
const isAffirmativeMeetupVercelPredicate = (text) => {
  const bounded = String.raw`[^,;:.!?]{0,80}`;
  const negated = new RegExp(
    String.raw`(?:\bVercel Cron\b${bounded}\b(?:does\s+not|is\s+not|isn['’]t|was\s+not|never|no)\b${bounded}\b(?:Meetup sync|meetup\/sync)\b|\bVercel Cron\b${bounded}\b(?:Meetup sync|meetup\/sync)\b${bounded}\b(?:does\s+not|is\s+not|isn['’]t|was\s+not|never)\b|\b(?:Meetup sync|meetup\/sync)\b${bounded}\b(?:does\s+not|is\s+not|isn['’]t|was\s+not|never|no)\b${bounded}\bVercel Cron\b)`,
    'i',
  ).test(text);
  if (negated) return false;
  return new RegExp(
    String.raw`(?:\b(?:on\s+)?Vercel Cron\b\s+(?:(?:handles?|handling|triggers?|triggering|runs?|running|owns?|owning|executes?|executing|hosts?|hosting)\s+(?:the\s+)?(?:Meetup sync|meetup\/sync)\b|for\s+(?:the\s+)?(?:Meetup sync|meetup\/sync)\b(?:\s+(?:is|was|remains?)\s+(?:used|active|enabled|configured|running))?)|\b(?:Meetup sync|meetup\/sync)\b${bounded}\b(?:runs?\s+on|uses?|is\s+(?:handled|triggered|hosted)\s+by)\s+Vercel Cron\b|\bfor\s+(?:the\s+)?(?:Meetup sync|meetup\/sync)\s+Vercel Cron\s+(?:is|was)\s+(?:used|active|enabled|configured|running)\b)`,
    'i',
  ).test(text);
};
function cronOwnershipMatchAllowance({ match, scope, scopes, compiled }) {
  const matchText = match[0];
  const meetupClaim = /\b(?:Meetup sync|meetup\/sync)\b/i.test(matchText) && /\bdaily\s+Inngest\s+function\b/i.test(matchText);
  const meetupNegated = /\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:(?:is\s+)?(?:not(?:\s+ever)?|never)|isn['’]t)\s+(?:also\s+)?(?:(?:a|the)\s+)?daily\s+Inngest\s+function\b/i.test(scope.text);
  if (meetupClaim && meetupNegated) return true;
  const exclusiveOwnership = /\bscheduled\s+(?:work|jobs?)\s+(?:runs?|is run)\s+only\s+(?:on|through|by)\s+Inngest\b|\b(?:all|every)\s+(?:scheduled\s+(?:work|jobs?)|crons?)\b/i.test(scope.text);
  const ownershipAllowance = overlapsAllowance(compiled.allowance, scope.context, scope.start + match.index);
  if (scope.kind === 'relative-adjunct' && exclusiveOwnership && !ownershipAllowance) return false;
  if (/\bscheduled\s+(?:work|jobs?)\b/i.test(matchText) && /\bfor\s+reminders?\s+(?:and|or|plus|as\s+well\s+as)\b/i.test(scope.sentence)) return false;
  const directReminderPredicate = /\bscheduled\s+(?:work|jobs?)\s+for\s+reminders?\b[^.!?]*\bInngest\b|\bscheduled\s+(?:work|jobs?)\b[^.!?]*\bInngest\b\s+for\s+reminders?(?:\s+today)?(?:,\s*not\s+Vercel Cron)?\s*$/i.test(scope.sentence);
  const reminderLocal = /\bscheduled\s+(?:work|jobs?)\b/i.test(scope.text) && !/\b(?:all|every)\s+scheduled\s+(?:work|jobs?)\b/i.test(scope.sentence) && !/\b(?:Meetup sync|meetup\/sync)\b/i.test(scope.sentence) && (
    directReminderPredicate
    || (!exclusiveOwnership && (
      /\bscheduled\s+(?:work|jobs?)\b[^.!?]*\bInngest\b,\s*(?:which|who)\b[^.!?]*\breminders?\b\s*$/i.test(scope.sentence)
      || /\bscheduled\s+(?:work|jobs?)\b[^.!?]*\bInngest\b,\s*only\s+(?:sends?\s+)?reminders?\s*$/i.test(scope.sentence)
    ))
  );
  if (reminderLocal) return true;
  const nonExclusive = !exclusiveOwnership;
  if (nonExclusive && /\bscheduled\s+(?:work|jobs?)\b/i.test(scope.text)) {
    const scheduledMentions = scope.sentence.match(/\bscheduled\s+(?:work|jobs?)\b/gi)?.length ?? 0;
    const meetupVercelSibling = scopes.some((other) => other.sentence === scope.sentence
      && isAffirmativeMeetupVercelPredicate(other.text)
      && (other === scope || other.sourceStart >= scope.sourceStart || scheduledMentions === 1));
    if (meetupVercelSibling) return true;
  }
  return null;
}
const cachedScopes = (cache, builder, candidate) => {
  let candidates = cache.scopes.get(builder);
  if (!candidates) { candidates = new Map(); cache.scopes.set(builder, candidates); }
  if (candidates.has(candidate)) return candidates.get(candidate);
  const scopes = builder(candidate);
  if (candidates.size >= 512) candidates.delete(candidates.keys().next().value);
  candidates.set(candidate, scopes);
  return scopes;
};
const cachedViolation = (cache, rule, candidate, evaluate) => {
  let candidates = cache.violations.get(rule);
  if (!candidates) { candidates = new Map(); cache.violations.set(rule, candidates); }
  if (candidates.has(candidate)) return candidates.get(candidate);
  const violation = evaluate();
  if (candidates.size >= 512) candidates.delete(candidates.keys().next().value);
  candidates.set(candidate, violation);
  return violation;
};
const testRegex = (matcher, text) => {
  if (!matcher) return false;
  matcher.lastIndex = 0;
  return matcher.test(text);
};
const createMatchCache = () => ({ scopes: new WeakMap(), violations: new WeakMap() });
export function matchesRule(rule, current, next, nextExempt, matchCache = createMatchCache()) {
  const compiled = compiledRule(rule);
  const violates = (candidate) => cachedViolation(matchCache, rule, candidate, () => {
    if (!rule.clauseScoped) {
      const normalized = candidate.replace(/\*\*|__/g, '');
      const lineAllowed = testRegex(compiled.lineAllowance, normalized);
      if (testRegex(compiled.line, normalized) && !lineAllowed) return true;
      const allowed = testRegex(compiled.allowance, normalized);
      return compiled.patterns.some(({ matcher, honorAllowance }) => testRegex(matcher, normalized) && (!honorAllowance || !allowed));
    }
    const builder = rule.scopeBuilder;
    if (typeof builder !== 'function') throw new TypeError(`${rule.id} clauseScoped rule needs a scopeBuilder`);
    const scopes = cachedScopes(matchCache, builder, candidate);
    return scopes.some((scope) => {
      const semanticAllowance = typeof rule.matchAllowance === 'function'
        ? (match) => rule.matchAllowance({ match, scope, scopes, compiled })
        : null;
      return hasUnallowedMatch(compiled.line, compiled.lineAllowance, scope, semanticAllowance) || compiled.patterns.some(({ matcher, honorAllowance }) => hasUnallowedMatch(matcher, honorAllowance ? compiled.allowance : null, scope, semanticAllowance));
    });
  });
  if (violates(current)) return true;
  if (!rule.multiline || !next || nextExempt || violates(next)) return false;
  return violates(`${current} ${next}`);
}
export function scanText(text, rules = RULES, { honorExemptions = true } = {}) {
  const violations = [];
  const lines = text.split('\n');
  const matchCache = createMatchCache();
  for (const [index, line] of lines.entries()) {
    if (honorExemptions && isExempt(line)) continue;
    const stripped = line.replace(/^\s*>\s?/, '');
    const nextLine = lines[index + 1] ?? '';
    const nextStripped = nextLine.replace(/^\s*>\s?/, '');
    for (const rule of rules) {
      if (rule.enabled === false) continue;
      const nextLineExempt = honorExemptions && isExempt(nextLine);
      if (matchesRule(rule, stripped, nextStripped, nextLineExempt, matchCache)) {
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
