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
const NO_VERCEL_CRONS = VERCEL_FACTS.cronPaths.length > 0
  ? /\bvercel\.json\b.{0,80}\b(?:does\s+not\s+have\s+(?:a\s+)?[`"']?crons?[`"']?\s+key|(?:has|contains)\s+no\b(?!\s+(?:other|additional|further|more|extra)\s+(?:\w+\s+)?[`\"']?crons?\b).{0,15}\bcrons?\b(?!\s+(?:other\s+than|except|besides|beyond|apart\s+from)\b))|(?:\bvercel\.json\b.{0,80})?\bno\s+[`"']?crons?[`"']?\s+key\b|\bthere\s+(?:are|is)\s+no\s+`?vercel\.json`?\s+crons?\b/i
  : /(?!)^/;
/**
 * A line containing any of these is exempt. Two categories:
 * historical framing ("superseded"), and lines that assert the CORRECT fact by
 * negation ("never `db push`") — those are the fix, not the drift.
 * The cron rule accepts only explicit historical framing because corrective
 * scheduler advice on the same line must not hide an exclusive ownership claim.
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
  {
    id: 'cron-ownership',
    pattern: /\bvercel\.json\b|\bno\s+[`"']?crons?[`"']?\s+key\b|\bscheduled\s+(?:work|jobs?)(?:\s*,[^,\n]{1,40},)?\s+(?:runs?|(?:is|are)\s+run)\b|\b(?:Meetup sync|meetup\/sync)\b.{0,100}\b(?:also )?daily Inngest function\b|\ball (?:scheduled (?:work|jobs?)|crons?)\b|\bInngest\b.{0,30}\b(?:handles?|owns?|runs?)\b.{0,20}\b(?:all|every)\b/i,
    exempt: isCronExempt,
    violations: cronOwnershipViolations,
    message: 'vercel.json owns Meetup cron entries while Inngest owns other scheduled jobs; neither exclusive ownership claim is accurate.',
  },
  {
    id: 'schema-key-hash-sha256',
    pattern: /`?keyHash`?[^.!?;\n]{0,80}\bSHA-256\b|\bSHA-256\b[^.!?;\n]{0,80}`?keyHash`?|\b(?:scoped\s+)?API[- ]keys?\b[^.!?;\n]{0,80}(?:\bSHA-256\b[^.!?;\n]{0,30}\bhash(?:es|ed|ing)?\b|\b(?:hash(?:es|ed|ing)?|stored as)\b[^.!?;\n]{0,30}\bSHA-256\b)|\bSHA-256\b[^.!?;\n]{0,60}\bAPI[- ]keys?\b[^.!?;\n]{0,40}\b(?:hash(?:es|ed|ing)?)\b|\bSHA-256\b[^.!?;\n]{0,20}\bhash(?:es)?\b[^.!?;\n]{0,40}\bAPI[- ]keys?\b/i,
    allowPattern: /`?keyHash`?[^.!?;\n]{0,30}\b(?:is|uses?|stores?)\s+(?:not|never)\b[^.!?;\n]{0,30}\bSHA-256\b|\bAPI[- ]keys?\s+(?:(?:(?:is|are|was|were|do|does|did|will|should|must)\s+)?(?:not|never|no\s+longer)|(?:is|are|was|were|do|does|did)n['’]t)\s+(?:(?:yet|currently|ever|still|actually)\s+)?(?:hash(?:es|ed|ing)?|stored?|us(?:e|es|ed|ing)|digest(?:s|ed)?)\b(?:(?!\b(?:instead|rather|but|bcrypt)\b)[^.!?;\n]){0,30}\bSHA-256\b|\bSHA-256\b\s+(?:is|was)\s+(?:not|never|no\s+longer)\s+(?:used|applied)\b[^.!?;\n]{0,40}\bAPI[- ]keys?\b/i,
    exempt: neverExempt,
    violations: sha256ApiKeyViolations,
    message: 'API keyHash values are bcrypt hashes; public documentation must not describe the retired SHA-256 representation.',
  },
  {
    id: 'schema-sold-counter',
    pattern: /`?sold`?.{0,80}\bincremented on purchase\b|\b(?:increment(?:s|ed)?|decrement(?:s|ed)?)\b.{0,100}(?:(?:(?:a|the|our|each|that|corresponding)\s+)?(?:[\w-]+\s+)?`?TicketType`?\s*(?:\?\s*)?(?:\.\s*(?:`?sold`?|\[\s*["']?sold["']?\s*\])|\[\s*["']?sold["']?\s*\])|(?:(?:a|the|our|each|that|corresponding)\s+)?(?:[\w-]+\s+)?ticket(?:['’]s)?\s+\(?`?sold`?\)?\s+(?:counts?|counters?)|(?:the\s+)?sold\s+(?:counts?|counters?)\s+on\s+(?:the\s+)?ticket)/i,
    exempt: neverExempt,
    continues: continuesWrappedClaim,
    violations: soldCounterViolations,
    message: 'TicketType.sold records imported Eventbrite occupancy and is not an application purchase counter.',
  },
  {
    id: 'schema-lowercase-esp-values',
    pattern: /\b(?:direction|status)\b[^.!?\n]{0,60}\b(?:push|pull|success|failed)\b/,
    exempt: neverExempt,
    violations: staleEspViolations,
    message: 'EspSync.direction and EspSync.status values are uppercase in current writers; lowercase ESP value inventories are stale.',
  },
  {
    id: 'schema-reviewed-by-clerk',
    pattern: /\b(?:ScholarshipApplication|scholarship(?: application)?)\b.{0,100}`?reviewedBy`?.{0,100}\b(?:stores?|contains?|holds?|records?|is)\s+(?!not\b)[^.!?\n]{0,50}\bClerk\b.{0,40}\buser ID\b|^(?:\|\s*)?`?reviewedBy`?\s*(?:\|\s*(?:`?[A-Za-z][A-Za-z0-9_]*(?:\[\])?\??`?\s*\|\s*)?|is\s+)(?!not\b)(?:(?:stores?\s+)?(?:the\s+)?reviewer['’]s\s+|(?:the\s+)?)?Clerk\b[^.!?\n|]{0,40}\buser ID\b/i,
    exempt: neverExempt,
    message: 'ScholarshipApplication.reviewedBy is not written by approve or deny and is not a Clerk user ID.',
  },
  {
    id: 'documentation-admin-tree',
    continues: continuesWrappedClaim,
    pattern: /(?:src\/app\/)?\(admin\)\/admin\//,
    allowPattern: /\b(?:not|never|no longer)\b[^.!?\n]{0,80}(?:src\/app\/)?\(admin\)\/admin\/|(?:src\/app\/)?\(admin\)\/admin\/[^.!?\n]{0,80}\b(?:does\s+not\s+exist|is\s+absent|was\s+removed)\b/i,
    exempt: neverExempt,
    message: 'The organizer application lives under src/app/(admin)/organizer/. The retired admin tree never existed in the current repository.',
  },
  {
    id: 'documentation-middleware-routes',
    continues: continuesWrappedClaim,
    pattern: /\bmiddleware\b.{0,260}(?<![\w/])\/admin(?!\w)|(?<![\w/])\/admin(?!\w).{0,160}\bmiddleware\b/i,
    exempt: neverExempt,
    violations: middlewareRouteViolations,
    message: 'The current middleware protects /organizer and role portals through src/lib/middleware/routes.ts; it does not use the retired /admin description.',
  },
  {
    id: 'documentation-networking-profile',
    pattern: /(?:\b(?:has|have|uses?|owns?)\b[^.!?\n]{0,50}\bNetworkingProfile\b|\bNetworkingProfile\b[^.!?\n]{0,50}\b(?:records?|model|relation(?:ship)?s?)\b)/i,
    allowPattern: /\b(?:not|no)\b[^.!?\n]{0,80}\bNetworkingProfile\b|\bNetworkingProfile\b[^.!?\n]{0,60}\b(?:not|zero matches|no matches)\b/i,
    exempt: neverExempt,
    message: 'NetworkingProfile is not a Prisma model, so maintained documentation must not claim schema relationships to it.',
  },
  {
    id: 'documentation-schema-facts',
    pattern: /`?espTagId`?[^.!?\n]{0,50}(?:tag\s+)?applied in ESP on purchase|\brecordType\b(?:[^.!?\n]{0,30}\b(?:is|equals?|stores?|values?)\b\s*[`"']?registration(?:[`"']|\b)|[^|\n]*\|\s*(?:`?[A-Za-z][A-Za-z0-9_]*(?:\[\])?\??`?\s*\|\s*)?[`"']?registration(?:[`"']|\b))|\bdiscountCodeId\b[^.!?\n]{0,30}\b(?:is\s+)?assigned on approval\b/i,
    allowPattern: /\b(?:[Nn]ot|[Nn]ever|[Nn]o longer)\b[^.!?\n]{0,50}\b(?:applied in ESP on purchase|assigned on approval)\b|\brecordType\b[^.!?\n]{0,50}\b(?:REGISTRATION|VIRTUAL_REGISTRATION)\b/,
    exempt: neverExempt,
    violations: documentationSchemaFactsViolations,
    message: 'These legacy ESP, record-type, and scholarship facts disagree with prisma/schema.prisma and current writers.',
  },
];

export const DOCUMENTATION_RULES = [
  ...RULES,
  {
    id: 'documentation-schema-compatibility',
    pattern: /`?sold`?.{0,50}\bincremented on purchase\b|`?keyHash`?.{0,50}\bSHA-256\b|`?reviewedBy`?.{0,50}\bClerk user ID\b|\bdirection\b.{0,50}\b(?:push\b.{0,20}\bpull|pull\b.{0,20}\bpush)\b/, violations: documentationSchemaCompatibilityViolations,
    message: 'DOCUMENTATION.md points to prisma/schema.prisma; these known stale security, purchase, and ESP-enum claims must not be restored.',
  },
  {
    id: 'documentation-legacy-schema-forms',
    continues: continuesWrappedClaim,
    pattern: /\bstatus\b[^.!?\n]{0,60}\b(?:success\b[^.!?\n]{0,30}\bfailed|failed\b[^.!?\n]{0,30}\bsuccess)\b|\bAttendee\s+1:1\s+NetworkingProfile\b|`?recordType`?[^.!?\n]{0,80}\bregistration\b/,
    violations: legacyDocumentationViolations,
    message: 'DOCUMENTATION.md must not restore its retired lowercase status, NetworkingProfile, or recordType forms.',
  },
];
export const FILE_RULES = new Map([
  ['DOCUMENTATION.md', { rules: DOCUMENTATION_RULES, honorExemptions: false }],
]);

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
  'DOCUMENTATION.md',
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'AUTHORSHIP.md',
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

const TRANSPARENT_INLINE_TAGS = new Set([
  'a', 'abbr', 'b', 'bdo', 'cite', 'code', 'del', 'dfn', 'em', 'i', 'ins',
  'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong',
  'sub', 'sup', 'time', 'tt', 'var',
]);
const BREAK_TAGS = new Set(['br', 'wbr']);
const RENDERED_ENTITIES = new Map([
  ['amp', '&'], ['apos', "'"], ['quot', '"'], ['ldquo', '“'], ['rdquo', '”'], ['lsquo', '‘'], ['rsquo', '’'], ['mdash', '—'], ['ndash', '–'], ['colon', ':'], ['comma', ','], ['equals', '='], ['vert', '|'], ['verbar', '|'], ['verticalline', '|'], ['lpar', '('], ['rpar', ')'], ['sol', '/'], ['plus', '+'], ['nbsp', '\u00a0'],
  ['ensp', '\u2002'],
  ['emsp', '\u2003'],
  ['thinsp', '\u2009'],
  ['thinspace', '\u2009'],
  ['hairsp', '\u200a'],
]);
const ZERO_WIDTH_CODE_POINTS = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
function decodeRenderedReference(reference, decimal, hexadecimal, named) {
  let value;
  if (decimal || hexadecimal) {
    const codePoint = Number.parseInt(decimal ?? hexadecimal, decimal ? 10 : 16);
    if (!Number.isSafeInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return reference;
    if (ZERO_WIDTH_CODE_POINTS.has(codePoint)) return '';
    value = String.fromCodePoint(codePoint);
  } else {
    value = RENDERED_ENTITIES.get(named.toLowerCase());
    if (value === undefined) return reference;
  }
  return /[\s\u00a0\u2000-\u200a\u202f\u205f\u3000]/u.test(value) ? ' ' : value;
}
function renderMarkdownLinkDestinations(text) {
  let rendered = '';
  let cursor = 0;
  while (cursor < text.length) {
    const labelStart = text.indexOf('[', cursor);
    if (labelStart < 0) return rendered + text.slice(cursor);
    const labelEnd = text.indexOf('](', labelStart + 1);
    if (labelEnd < 0) return rendered + text.slice(cursor);
    let depth = 1;
    let linkEnd = labelEnd + 2;
    for (; linkEnd < text.length && depth > 0; linkEnd += 1) {
      if (text[linkEnd] === '\\') linkEnd += 1;
      else if (text[linkEnd] === '(') depth += 1;
      else if (text[linkEnd] === ')') depth -= 1;
    }
    if (depth !== 0) return rendered + text.slice(cursor);
    const linkBody = text.slice(labelEnd + 2, linkEnd - 1).trim();
    const destination = linkBody.startsWith('<')
      ? linkBody.slice(1, linkBody.indexOf('>') >= 0 ? linkBody.indexOf('>') : undefined)
      : linkBody.match(/^(?:\\.|[^\s])+/)?.[0] ?? '';
    const titleBody = linkBody.slice(linkBody.startsWith('<') ? linkBody.indexOf('>') + 1 : destination.length).trim(); const title = titleBody.match(/^(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))$/)?.slice(1).find((value) => value !== undefined) ?? ''; rendered += `${text.slice(cursor, labelStart)}${text.slice(labelStart + 1, labelEnd)} ${destination} ${title}`;
    cursor = linkEnd;
  }
  return rendered;
}
function renderReferenceLabels(text, instrumentation) {
  const rendered = [];
  let cursor = 0;
  let work = 0;
  while (cursor < text.length) {
    if (text[cursor] !== '[') {
      rendered.push(text[cursor]);
      cursor += 1;
      work += 1;
      continue;
    }
    const labelEnd = text.indexOf(']', cursor + 1);
    work += labelEnd < 0 ? text.length - cursor : labelEnd - cursor + 1;
    if (labelEnd < 0) {
      rendered.push(text.slice(cursor));
      break;
    }
    const label = text.slice(cursor + 1, labelEnd);
    if (text[labelEnd + 1] === '[') {
      const referenceEnd = text.indexOf(']', labelEnd + 2);
      work += referenceEnd < 0 ? text.length - labelEnd - 1 : referenceEnd - labelEnd - 1;
      if (referenceEnd >= 0) {
        rendered.push(label);
        cursor = referenceEnd + 1;
        continue;
      }
    }
    const previous = text[cursor - 1] ?? '';
    const next = text[labelEnd + 1] ?? '';
    if (!label.includes('\n') && !/[\w.]/.test(previous) && !/[([\]]/.test(next)) {
      rendered.push(label);
      cursor = labelEnd + 1;
      continue;
    }
    rendered.push(text.slice(cursor, labelEnd + 1));
    cursor = labelEnd + 1;
  }
  if (instrumentation) instrumentation.shortcutReferenceWork = (instrumentation.shortcutReferenceWork ?? 0) + work;
  return rendered.join('');
}
function normalizeMarkdown(text, instrumentation) {
  let rendered = renderMarkdownLinkDestinations(text.replace(/^\s*>\s?/, ''));
  let previous;
  do {
    previous = rendered;
    rendered = rendered
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\/?([a-z][\w:-]*)(?:\s+(?:[^"'<>]|"[^"]*"|'[^']*')*)?\s*\/?>/gi, (tag, name) => {
        const normalizedName = name.toLowerCase();
        const title = !/^<\//.test(tag) && tag.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i); const titleText = title ? title[1] ?? title[2] ?? title[3] : '';
        if (BREAK_TAGS.has(normalizedName)) return ` ${titleText} `;
        if (normalizedName === 'a' && !/^<\//.test(tag)) {
          const href = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
          return ` ${href ? href[1] ?? href[2] ?? href[3] : ''} ${titleText} `;
        }
        return TRANSPARENT_INLINE_TAGS.has(normalizedName) ? ` ${titleText} ` : tag;
      })
      .replace(/&(?:#([0-9]+)|#x([0-9a-f]+)|([a-z][a-z0-9]+));/gi, decodeRenderedReference)
      .replace(/(\*{1,3}|~~|`)(.+?)\1/g, '$2')
      .replace(/(?<!\w)(_{1,3})(.+?)\1(?!\w)/g, '$2');
    rendered = renderReferenceLabels(rendered, instrumentation);
  } while (rendered !== previous);
  return rendered.replace(/[ \t]{2,}/g, ' ');
}
const normalizedAllowMarkers = ALLOW_MARKERS.map((marker) => normalizeMarkdown(marker));
function isNormalizedExempt(line) { return normalizedAllowMarkers.some((marker) => line.includes(marker)); }
export function isExempt(line) { return isNormalizedExempt(normalizeMarkdown(line)); }
function neverExempt() {
  return false;
}
function isEspFactExempt(clause) {
  return /\b(?:direction|status)\b[^.!?;\n]{0,40}\b(?:not|never)\b[^.!?;\n]{0,40}\b(?:push|pull|success|failed)\b/i.test(clause);
}
const CRON_ALLOW_MARKERS = ['historical', 'Historical', 'superseded', 'Superseded'];
function isCronExempt(line) {
  return CRON_ALLOW_MARKERS.some((marker) => line.includes(marker));
}
const scheduledInngestClaim = /\bscheduled\s+(?:work|jobs?)\s+(?:runs?|(?:is|are)\s+run)\s+(?:(only|exclusively)\s+)?(?:on|through|by)\s+[*`]{0,2}Inngest(?:[*`]{0,2})/i;
const schedulerSentences = (candidate) => candidate.split(/(?<=[.!?;])(?:\s+|$)/);
const meetupInngestClaim = /\b(?:Meetup sync|meetup\/sync)\b[^.!?;|\n]{0,100}\bdaily Inngest function\b/i;
const inheritedInngestPredicate = /^(?:(?:is|was)(?:\s+(?:also|still|currently|now|already|only|not|never|no\s+longer))*|(?:is|was)n['’]t(?:\s+also)?|also(?:\s+not)?|not)?\s*(?:(?:a|the)\s+)?daily\s+Inngest\s+function[.!?]?$/i;
function hasBoundedNegation(prefix) {
  return isNegatedPredicate(prefix) || /(?:[—–-]\s*|\b)(?:not|never|no\s+longer|cannot|can['’]t)\s+(?:(?:also|still)\s+)?(?:a|the)?\s*$/i.test(prefix);
}
function deniesVercelScheduler(clause) {
  return (
    /\b(?:not(?:\s+on)?|instead of|rather than|without|except)\s+(?:the\s+)?(?:use of\s+)?Vercel\b/i.test(clause) ||
    /\b(?:do\s+not|don['’]t|never)\s+(?:use|run|schedule|trigger|let)[^.!?;\n]{0,30}\bVercel\b/i.test(clause) ||
    /^\s*No\s+Vercel\s+Cron\b/i.test(clause) ||
    /\bVercel\s+Cron\b[^.!?;\n]{0,30}\b(?:must\s+not|is\s+not|does\s+not|can(?:not|['’]t)|won['’]t|never|no\s+longer|(?:is|does)n['’]t)\s+(?:run|schedule|trigger|sync|handle)(?:s|ed|ing)?\b[^.!?;\n]{0,40}\b(?:Meetup|sync|endpoints?)\b/i.test(clause)
  );
}
function isMeetupVercelSentence(candidate, sentences = schedulerSentences(candidate)) {
  return sentences.some((sentence) => {
    const schedulesMeetup = /\bVercel\s+Cron\b[^.!?;\n]{0,60}\b(?:Meetup|sync)\b|\bMeetup\b[^.!?;\n]{0,60}\bVercel\s+Cron\b/i.test(sentence);
    return schedulesMeetup && !deniesVercelScheduler(sentence);
  });
}
function isGeneralVercelCoScheduling(candidate) {
  return schedulerSentences(candidate).some((sentence) =>
    (
      /^\s*[,—–-]?\s*and\s+(?:on\s+)?Vercel\s+Cron\b/i.test(sentence) ||
      /^\s*Vercel\s+Cron\b.{0,40}\b(?:runs?|owns?|handles?|schedules?|triggers?)\b.{0,40}\bscheduled (?:work|jobs?)\b/i.test(sentence)
    ) &&
    !deniesVercelScheduler(sentence)
  );
}
function hasMeetupInngestClaim(candidate) {
  const normalized = normalizeMarkdown(candidate);
  const clauses = normalized
    .split(/(?<=[.!?;])(?:\s+|$)|\||\s+\/\s+/)
    .flatMap((clause) => splitTopLevelClauses(clause))
    .map((clause) => clause.trim())
    .filter(Boolean);
  let meetupSeen = false;
  for (const clause of clauses) {
    const hasMeetup = /\b(?:Meetup sync|meetup\/sync)\b/i.test(clause);
    if (hasMeetup) meetupSeen = true;
    const dailyPredicate = /\bdaily\s+Inngest\s+function\b/i.exec(clause);
    if (meetupInngestClaim.test(clause) && dailyPredicate) {
      const subject = clause.search(/\b(?:Meetup sync|meetup\/sync)\b/i);
      const prefix = clause.slice(subject, dailyPredicate.index).replace(/\b(?:a|the)\s*$/i, '');
      if (!hasBoundedNegation(prefix) && !/\bdo not describe\b/i.test(clause)) return true;
    }
    if (meetupSeen && inheritedInngestPredicate.test(clause) && dailyPredicate) {
      const prefix = clause.slice(0, dailyPredicate.index).replace(/\b(?:a|the)\s*$/i, '');
      if (!hasBoundedNegation(prefix)) return true;
    }
  }
  return false;
}
function splitTopLevelClauses(candidate) {
  const clauses = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < candidate.length; index += 1) {
    const character = candidate[index];
    if (character === '(') depth += 1;
    if (character === ')') depth = Math.max(0, depth - 1);
    if (depth > 0) continue;

    const remainder = candidate.slice(index);
    const conjunction = remainder.match(/^\s+(?:and|but|while)\s+/i)?.[0];
    if (character !== ',' && character !== ';' && !conjunction) continue;
    clauses.push(candidate.slice(start, index).trim());
    index += conjunction ? conjunction.length - 1 : 0;
    start = index + 1;
  }
  clauses.push(candidate.slice(start).trim());
  return clauses.filter(Boolean);
}
const exactAdminPath = /(?<![\w/])\/admin(?!\w)/gi;
function boundaryMatches(candidate, pattern) {
  return [...candidate.matchAll(pattern)].filter((match) => match[0] !== '.' || !/(?:\be\.g|\bi\.e|\betc|\beg|\bincl|\bcf)\.$/i.test(candidate.slice(0, match.index + 1)));
}
function sentenceEnd(candidate, start) {
  const boundary = boundaryMatches(candidate.slice(start), /[;!?]|\.(?=\s|$)/g)[0];
  return boundary ? boundary.index + start : candidate.length;
}
function sentenceStart(candidate, end) {
  const boundaries = boundaryMatches(candidate.slice(0, end), /[;!?]|\.(?=\s|$)/g);
  const lastBoundary = boundaries.at(-1);
  return lastBoundary ? lastBoundary.index + lastBoundary[0].length : 0;
}
const sourcePathPattern = String.raw`(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+`;
const sourceExtensionPattern = /\.(?:c?m?js|jsx|tsx?|md)\b/gi;
const sourcePathCharacter = /[\w./-]/;
const blankMatch = (match) => match.replace(/[^\n]/g, ' ');
function sourceFiles(candidate, instrumentation) {
  const files = [];
  let cursor = 0;
  while (cursor < candidate.length) {
    while (cursor < candidate.length && !sourcePathCharacter.test(candidate[cursor])) cursor += 1;
    const start = cursor;
    while (cursor < candidate.length && sourcePathCharacter.test(candidate[cursor])) cursor += 1;
    if (start === cursor) continue;
    const token = candidate.slice(start, cursor);
    sourceExtensionPattern.lastIndex = 0;
    const extensions = [...token.matchAll(sourceExtensionPattern)];
    const extension = extensions.at(-1);
    if (!extension || !/^\.*$/.test(token.slice(extension.index + extension[0].length))) continue;
    const text = token.slice(0, extension.index + extension[0].length);
    if (/^(?:\.{0,2}\/)?(?:[\w.-]+\/)*[\w-]+\.(?:c?m?js|jsx|tsx?|md)$/i.test(text)) files.push({ 0: text, index: start });
  }
  if (instrumentation) {
    instrumentation.citationCharacters = (instrumentation.citationCharacters ?? 0) + candidate.length;
    instrumentation.citationSearchWork = (instrumentation.citationSearchWork ?? 0) + candidate.length;
  }
  return files;
}
function maskSourcePaths(candidate) { return candidate.replace(new RegExp(`,\\s*(?:see\\s+)?${sourcePathPattern}\\s*,`, 'gi'), blankMatch).replace(new RegExp(sourcePathPattern, 'g'), blankMatch); }
function routeClauseStarts(candidate, instrumentation) {
  const starts = [];
  const conjunctionPattern = /(?:and|but|while)(?=\s)/iy;
  const determinerPattern = /the(?=\s)/iy;
  const routePattern = /\/\w/y;
  const isWhitespace = (character) => character !== undefined && /\s/u.test(character);
  const skipWhitespace = (start) => {
    let cursor = start;
    while (isWhitespace(candidate[cursor])) cursor += 1;
    return cursor;
  };
  for (let index = 0; index < candidate.length;) {
    const start = index;
    let whitespaceStart = index;
    if (candidate[index] === ',' && isWhitespace(candidate[index + 1])) whitespaceStart += 1;
    else if (!isWhitespace(candidate[index])) {
      index += 1;
      continue;
    }
    let cursor = skipWhitespace(whitespaceStart);
    conjunctionPattern.lastIndex = cursor;
    const conjunction = conjunctionPattern.exec(candidate)?.[0];
    if (!conjunction) {
      index = cursor;
      continue;
    }
    cursor = skipWhitespace(cursor + conjunction.length);
    determinerPattern.lastIndex = cursor;
    if (determinerPattern.test(candidate)) cursor = skipWhitespace(cursor + 3);
    if (/[\x60"']/.test(candidate[cursor] ?? '')) cursor += 1;
    routePattern.lastIndex = cursor;
    if (
      routePattern.test(candidate) ||
      /[;!?]/.test(candidate[cursor] ?? '') ||
      candidate[cursor] === '.' && (cursor + 1 === candidate.length || isWhitespace(candidate[cursor + 1])) ||
      cursor === candidate.length
    ) starts.push(start);
    index = Math.max(cursor, index + 1);
  }
  if (instrumentation) instrumentation.routeClauseSearchWork = (instrumentation.routeClauseSearchWork ?? 0) + candidate.length;
  return starts;
}
function sourceCitationRanges(candidate, instrumentation) {
  const files = sourceFiles(candidate, instrumentation); const fileStarts = new Int32Array(candidate.length + 1); for (const file of files) fileStarts[file.index + 1] += 1; for (let index = 1; index < fileStarts.length; index += 1) fileStarts[index] += fileStarts[index - 1];
  const hasFile = (start, end) => fileStarts[end] > fileStarts[start]; const suffixPattern = /(?::\d+)?(?:#[^\s.!?;]*)?(?:\?[^\s.!?;]*=[^\s.!?;]*)?/y; const citationView = candidate.split('');
  for (const file of files) { const fileEnd = file.index + file[0].length; suffixPattern.lastIndex = fileEnd; const suffixEnd = fileEnd + (suffixPattern.exec(candidate)?.[0].length ?? 0); for (let index = file.index; index < suffixEnd; index += 1) if (/[.!?;:]/.test(citationView[index])) citationView[index] = ' '; }
  const boundaries = new Uint8Array(candidate.length + 1); for (const match of boundaryMatches(citationView.join(''), /[;!?]|\.(?=\s|$)/g)) boundaries[match.index] = 1; const nextBoundary = new Int32Array(candidate.length + 1); let boundary = candidate.length; for (let index = candidate.length; index >= 0; index -= 1) { if (boundaries[index]) boundary = index; nextBoundary[index] = boundary; }
  const routeClauses = new Int32Array(candidate.length + 1); routeClauses.fill(candidate.length); for (const start of routeClauseStarts(candidate, instrumentation)) routeClauses[start] = start; let routeClause = candidate.length; for (let index = candidate.length; index >= 0; index -= 1) { if (routeClauses[index] !== candidate.length) routeClause = index; if (boundaries[index]) routeClause = candidate.length; routeClauses[index] = routeClause; }
  if (instrumentation) instrumentation.citationSearchWork += candidate.length;
  const ranges = []; const starts = [];
  for (let index = 0; index < candidate.length; index += 1) { if (candidate[index] === '(') starts.push(index); else if (candidate[index] === ')' && starts.length > 0) { const start = starts.pop(); if (hasFile(start + 1, index)) ranges.push([start + 1, index]); } }
  if (instrumentation) instrumentation.citationSearchWork += starts.length;
  for (const start of starts) { const contentStart = start + 1; const limit = nextBoundary[contentStart]; if (!hasFile(contentStart, limit)) continue; const clause = routeClauses[contentStart]; const end = clause < limit && hasFile(contentStart, clause) ? clause : limit; if (hasFile(contentStart, end)) ranges.push([contentStart, end]); }
  for (const citation of candidate.matchAll(/,([^,()\n]{0,160}),/g)) if (hasFile(citation.index + 1, citation.index + citation[0].length - 1)) ranges.push([citation.index + 1, citation.index + citation[0].length - 1]); const changes = new Int32Array(candidate.length + 1); for (const [start, end] of ranges) { changes[start] += 1; changes[end] -= 1; } const merged = []; let depth = 0; let start = 0; for (let index = 0; index <= candidate.length; index += 1) { const prior = depth; depth += changes[index]; if (prior === 0 && depth > 0) start = index; if (prior > 0 && depth === 0) merged.push([start, index]); } return merged;
}
function maskSourceCitationBoundaries(candidate, ranges = sourceCitationRanges(candidate)) { const characters = candidate.split(''); const protectedDots = new Set([...candidate.matchAll(/\bTicketType\.sold\b/g)].map((match) => match.index + match[0].indexOf('.'))); for (const [start, end] of ranges) { for (let index = start; index < end; index += 1) if (/[.!?;:,—–]/.test(characters[index]) && !protectedDots.has(index)) characters[index] = ' '; for (const token of candidate.slice(start, end).matchAll(/\b(?:and|but|while)\b|--/gi)) for (let index = start + token.index; index < start + token.index + token[0].length; index += 1) characters[index] = ' '; } return characters.join(''); }
function blankSourceCitationSpans(candidate, ranges = sourceCitationRanges(candidate)) { const characters = candidate.split(''); for (const [start, end] of ranges) { for (let index = start; index < end; index += 1) if (characters[index] !== '\n') characters[index] = ' '; const opener = candidate[start - 1]; if (opener === '(' || opener === ',') characters[start - 1] = ' '; if (opener === '(' && candidate[end] === ')' || opener === ',' && candidate[end] === ',') characters[end] = ' '; } return characters.join(''); }
function maskSourceCitations(candidate) { return maskSourcePaths(blankCompleteParenthesisPairs(candidate, new RegExp(`^[^()]*${sourcePathPattern}[^()]*$`))); }
function isNegatedPredicate(prefix) { const masked = blankCompleteParenthesisPairs(maskSourceCitations(prefix)).replace(/,\s*(?:see\s+)?[^,(]{0,80},\s*$/i, ' '); const boundary = [...masked.matchAll(/,\s*|[:—–(]\s*|\s+--?\s+/g)].at(-1); const text = masked.slice(boundary ? boundary.index + boundary[0].length : 0).toLowerCase().replaceAll('’', "'").trim(); const tokens = text.match(/[a-z]+n't|[a-z]+/g) ?? []; const auxiliaries = new Set(['do', 'does', 'did', 'can', 'could', 'will', 'would', 'may', 'might', 'must', 'shall', 'should', 'need', 'is', 'are', 'was', 'were', 'has', 'have', 'had']); const modifiers = (start) => tokens.length - start <= 2 && tokens.slice(start).every((token) => !['and', 'but', 'while'].includes(token));
  for (let index = Math.max(0, tokens.length - 4); index < tokens.length; index += 1) { const token = tokens[index]; if ((token === 'cannot' || token.endsWith("n't")) && modifiers(index + 1)) return true; if (token === 'not' && auxiliaries.has(tokens[index - 1]) && modifiers(index + 1)) return true; if (token === 'never' && modifiers(index + 1)) return true; if (token === 'no' && tokens[index + 1] === 'longer' && modifiers(index + 2)) return true; } return /\bstopped\s*$/i.test(text); }
function isNegatedPassivePrefix(prefix) { return /\bnot(?:\s+been)?\s*$/i.test(prefix) || isNegatedPredicate(prefix.replace(/\b(?:be|being|been)\s*$/i, '')); }
function blankCompleteParenthesisPairs(candidate, contentPattern) { const starts = []; const changes = new Int32Array(candidate.length + 1); for (let index = 0; index < candidate.length; index += 1) { if (candidate[index] === '(') starts.push(index); else if (candidate[index] === ')' && starts.length > 0) { const start = starts.pop(); if (!contentPattern || contentPattern.test(candidate.slice(start + 1, index))) { changes[start] += 1; changes[index + 1] -= 1; } } } let depth = 0; let masked = ''; for (let index = 0; index < candidate.length; index += 1) { depth += changes[index]; masked += depth > 0 && candidate[index] !== '\n' ? ' ' : candidate[index]; } return masked; }
function clauseStart(candidate, end) { const parenthesisMasked = blankCompleteParenthesisPairs(candidate.slice(0, end)) + candidate.slice(end); const prefix = parenthesisMasked.replace(/(\b(?:do\s+not|don['’]t)\s+claim\s*),(?:(?![.!?;\n(]).)*?,(?=\s*(?:that\s+)?(?:middleware\b|(?:the\s+)?(?:`?\/(?:admin|speaker)|page\s+path|routes?)\b))/gi, (parenthetical, claim) => claim.padEnd(parenthetical.length, ' ')).slice(0, end); const boundaries = prefix.matchAll(/[.!?;,:—–(]\s*|\s+--?\s+|\s+(?:but|while|and)\s+/gi); const boundary = [...boundaries].at(-1); return boundary ? boundary.index + boundary[0].length : 0; }
function hasClaimProhibition(prefix) { return /\b(?:do\s+not|don['’]t)\s+claim\b/i.test(prefix); }
function hasGoverningClaimProhibition(candidate, end) { const clause = candidate.slice(clauseStart(candidate, end), end); if (hasClaimProhibition(blankCompleteParenthesisPairs(clause))) return true; const sentencePrefix = candidate.slice(sentenceStart(candidate, end), end); return /\b(?:do\s+not|don['’]t)\s+claim\s+(?:the\s+)?following\s*(?::|,|—|–|--?)\s*[^!?;]*$/i.test(blankCompleteParenthesisPairs(sentencePrefix)); }
function isRemovalClause(prefix, suffix = '') { const boundary = [...prefix.matchAll(/(?:\s--?\s|[:—–])/g)].at(-1); const local = boundary ? prefix.slice(boundary.index + boundary[0].length) : prefix; return /\bnot\s+(?:the\s+)?$/i.test(local) || /\b(?:no\s+longer|never)\s+(?:lists?|mentions?|includes?|documents?|uses?)\s+(?:the\s+)?$/i.test(local) || /\bretired\s*$/i.test(local) && /^\s*(?:route|path|page|console)?\s*(?:is|was)?\s*removed\b/i.test(suffix); }
function suffixAfterLeadingCitation(suffix) {
  const file = sourceFiles(suffix)[0];
  if (!file || !/^\s*[(,]*\s*(?:see\s+)?[(,]*\s*$/i.test(suffix.slice(0, file.index))) return suffix;
  return suffix.slice(file.index + file[0].length).replace(/^\S*(?:\s+|$)|^[\s),]*/, '');
}
function isIndependentRedirectClause(prefix, suffix, citationPrefix = blankSourceCitationSpans(prefix)) {
  const governor = /(?:\bwhile|\bbut|\band|,\s*and)\s*,?\s+(?:the\s+)?$/i.test(citationPrefix);
  const visibleSuffix = suffixAfterLeadingCitation(suffix);
  return governor && /^\s*(?:page(?:\s+path)?\s+)?(?:308[- ]?)?redirects?\b/i.test(visibleSuffix);
}
const SUBJECT_FILLERS = new Set(['it', 'this', 'that', 'they', 'also', 'then', 'still', 'now', 'only', 'even', 'already', 'always', 'currently', 'additionally', 'both', 'either', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'will', 'would', 'can', 'could', 'may', 'might', 'must', 'shall', 'should', 'to', 'not', 'never', 'no', 'longer', 'cannot']);
const SUBORDINATE_OPENER = /^(?:which|who|whose|in|on|at|by|for|with|under|via|when|if|as|per|during|after|before|once|unless|where|see|like|unlike)$/;
function explicitMiddlewareSubject(prefix) {
  const withoutComparison = prefix.replace(/^\s*Unlike\b[^,]*,\s*/i, '');
  const subject = withoutComparison.split(/[,:—–()|]|\s--?\s|\s+(?:and|but|while|or)\s+/i).at(-1);
  return /\bmiddleware\b/i.test(subject ?? '');
}
function hasMiddlewareSubject(candidate, view, blankCitationView, priorEnd, predicateIndex) {
  const sentence = sentenceStart(view, predicateIndex);
  const localStart = Math.max(priorEnd, sentence);
  const local = blankCitationView.slice(localStart, predicateIndex);
  if (explicitMiddlewareSubject(local)) return true;
  const raw = local.toLowerCase().replaceAll('’', "'").match(/[a-z][\w.'/-]*/g) ?? [];
  const words = raw.filter((word) => !SUBJECT_FILLERS.has(word) && !word.endsWith("n't"));
  const coordinatedContinuation = /\b(?:and|but|or)\s*$/i.test(local);
  if (!coordinatedContinuation && words.length > 0 && !SUBORDINATE_OPENER.test(words[0])) return false;
  const firstPredicate = candidate.slice(sentence, predicateIndex).search(/\b(?:protect(?:s|ing)?|guard(?:s|ing)?|handle(?:s|ing)?)\b/i);
  const inheritedPrefix = candidate.slice(sentence, firstPredicate >= 0 ? sentence + firstPredicate : predicateIndex);
  return explicitMiddlewareSubject(inheritedPrefix);
}
function maskPassiveSubjectAppositives(candidate) { const characters = candidate.split(''); for (const admin of candidate.matchAll(exactAdminPath)) { const suffixStart = admin.index + admin[0].length; const suffix = candidate.slice(suffixStart, Math.min(sentenceEnd(candidate, suffixStart), suffixStart + 180)); const predicateIndex = suffix.search(/\b(?:is\s+)?(?:protected|guarded|handled)(?:\s+by)?\s+(?:the\s+)?(?:[\w.'’-]+\s+)*middleware\b/i); if (predicateIndex < 0) continue; const prefix = suffix.slice(0, predicateIndex); for (const aside of prefix.matchAll(/,\s*([^,\n]{1,80}),|([—–])\s*([^—–\n]{1,80})\s*\2/g)) { const content = aside[1] ?? aside[3]; if (/[()]|\b(?:and|but|while|not|never|no\s+longer|removed?|doesn['’]t|isn['’]t|aren['’]t)\b|(?<![\w/])\/admin(?!\w)/i.test(content)) continue; const start = suffixStart + aside.index; for (let index = start; index < start + aside[0].length; index += 1) if (characters[index] !== '\n') characters[index] = ' '; } } return characters.join(''); }
function analyzeMiddlewareCandidate(candidate, instrumentation) {
  const normalized = normalizeMarkdown(candidate, instrumentation);
  const citationRanges = sourceCitationRanges(normalized, instrumentation);
  const citationView = maskSourceCitationBoundaries(normalized, citationRanges);
  const blankCitationView = blankSourceCitationSpans(normalized, citationRanges);
  return { normalized, citationRanges, citationView, blankCitationView };
}
function middlewareRouteViolations(candidate, context, rule) {
  const analysis = context.middlewareAnalysis?.(candidate) ?? analyzeMiddlewareCandidate(candidate);
  const { normalized, citationRanges, citationView, blankCitationView } = analysis;
  const isCitationObject = (start, end) => citationRanges.some(([citationStart, citationEnd]) => start >= citationStart && end <= citationEnd);
  const adminPath = String.raw`(?<![\w/])\/admin(?!\w)`;
  const descriptors = String.raw`(?:[\w.'’-]+\s+)*`; const passivePrefix = String.raw`(?:(?!\s+(?:and|but|while|--)\s+)[^.!?;:,—–\n])`; const passiveAfterPath = new RegExp(`${adminPath}(?:${passivePrefix}{0,100}|${passivePrefix}{0,100},\\s*\\((?:(?!\\s+(?:and|but|while|--)\\s+)[^.!?;:—–\\n]){0,80})\\b(?:[\\w'’]+\\s+){0,6}(?:protected|guarded|handled)\\s+by\\s+(?:the\\s+)?${descriptors}middleware\\b`, 'gi'); const passiveSubjectView = maskPassiveSubjectAppositives(citationView);
  const passiveBeforePath = new RegExp(`\\b(?:protected|guarded|handled)(?:\\s+by)?\\s+(?:the\\s+)?${descriptors}middleware\\b(?:(?!\\b(?:protected|guarded|handled)(?:\\s+by)?\\s+(?:the\\s+)?${descriptors}middleware\\b)[^.!?;\\n]){0,160}${adminPath}`, 'gi');
  for (const passive of passiveSubjectView.matchAll(passiveAfterPath)) {
    const predicate = passive[0].match(/\b(?:protected|guarded|handled)\b/i); const isNegated = isNegatedPassivePrefix(passive[0].slice(0, predicate.index));
    const isProhibited = hasGoverningClaimProhibition(normalized, passive.index);
    if (!isNegated && !isProhibited) return [rule.message];
  }
  for (const passive of citationView.matchAll(passiveBeforePath)) {
    const predicatePrefix = localSubjectPrefix(normalized, passive.index); const pathIndex = passive[0].search(new RegExp(adminPath, 'i')); const beforePath = passive[0].slice(0, pathIndex);
    const adminStart = passive.index + pathIndex;
    const isBalancedCitationObject = citationRanges.some(([citationStart, citationEnd]) =>
      adminStart >= citationStart &&
      adminStart + '/admin'.length <= citationEnd &&
      (normalized[citationStart - 1] === '(' && normalized[citationEnd] === ')' || normalized[citationStart - 1] === ',' && normalized[citationEnd] === ',')
    );
    if (isBalancedCitationObject) continue;
    const isNegated = isNegatedPassivePrefix(predicatePrefix) || /\b(?:not|never)\s+(?:the\s+)?$/i.test(beforePath); const isProhibited = hasGoverningClaimProhibition(normalized, passive.index);
    const redirectPrefix = normalized.slice(passive.index, passive.index + pathIndex); const citationPrefix = blankCitationView.slice(passive.index, passive.index + pathIndex); const afterPath = normalized.slice(passive.index + pathIndex + '/admin'.length, sentenceEnd(citationView, passive.index)); if (!isNegated && !isProhibited && !isIndependentRedirectClause(redirectPrefix, afterPath, citationPrefix) && !isRemovalClause(beforePath, afterPath)) return [rule.message];
  }
  const predicates = [...normalized.matchAll(/\b(protect(?:s|ing)?|guard(?:s|ing)?|handle(?:s|ing)?)\b/gi)];
  for (const [predicateIndex, predicate] of predicates.entries()) {
    const priorPredicateEnd = predicateIndex > 0
      ? predicates[predicateIndex - 1].index + predicates[predicateIndex - 1][0].length
      : sentenceStart(citationView, predicate.index);
    if (isNegatedPredicate(normalized.slice(priorPredicateEnd, predicate.index)) || hasGoverningClaimProhibition(normalized, predicate.index) || !hasMiddlewareSubject(normalized, citationView, blankCitationView, predicateIndex > 0 ? predicates[predicateIndex - 1].index + predicates[predicateIndex - 1][0].length : 0, predicate.index)) continue;
    const start = predicate.index + predicate[0].length;
    const end = Math.min(predicates[predicateIndex + 1]?.index ?? normalized.length, sentenceEnd(citationView, start));
    const objectSpan = normalized.slice(start, end);
    for (const admin of objectSpan.matchAll(exactAdminPath)) {
      const adminStart = start + admin.index;
      if (isCitationObject(adminStart, adminStart + admin[0].length)) continue;
      const beforePath = objectSpan.slice(0, admin.index);
      const afterPath = objectSpan.slice(admin.index + admin[0].length);
      const pathIsNegated = /\b(?:not|never)\s+(?:the\s+)?$/i.test(beforePath);
      const citationPrefix = blankCitationView.slice(start, start + admin.index);
      if (!pathIsNegated && !isIndependentRedirectClause(beforePath, afterPath, citationPrefix) && !isRemovalClause(beforePath, afterPath)) return [rule.message];
    }
  }
  return [];
}
function localSubjectPrefix(candidate, verbIndex) {
  const beforeVerb = candidate.slice(0, verbIndex);
  const boundaryCandidate = maskSourceCitations(beforeVerb);
  const boundaries = [
    ...boundaryCandidate.matchAll(/[.!?;,]\s*/g),
    ...boundaryCandidate.matchAll(/\s+(?:and|but|while)\s+/gi),
  ];
  const boundary = boundaries.sort((left, right) => left.index - right.index).at(-1);
  return beforeVerb.slice(boundary ? boundary.index + boundary[0].length : 0);
}
function soldCounterViolations(candidate, _context, rule) {
  const normalized = normalizeMarkdown(candidate);
  const passiveClaims = [...normalized.matchAll(/\bsold\b([^.!?;\n]{0,50}?)\bincremented\s+on\s+purchase\b/gi)];
  if (passiveClaims.some((claim) => !isNegatedPassivePrefix(claim[1]))) return [rule.message];
  const determinerAndDescriptor = String.raw`(?:(?:a|the|our|each|that|corresponding)\s+)?(?:[\w-]+\s+)?`;
  const soldObject = new RegExp(`^(?:\\s+${determinerAndDescriptor}TicketType\\s*(?:\\?\\s*)?(?:\\.\\s*(?:sold\\b|\\[\\s*["']?sold["']?\\s*\\])|\\[\\s*["']?sold["']?\\s*\\])(?:\\s+(?:field|value)\\b)?|\\s+${determinerAndDescriptor}ticket(?:['’]s)?\\s+\\(?sold\\)?\\s+(?:counts?|counters?)\\b|\\s+(?:the\\s+)?sold\\s+(?:counts?|counters?)\\s+on\\s+(?:the\\s+)?ticket\\b)`, 'i');
  for (const mutation of normalized.matchAll(/\b(?:increment(?:s|ed)?|decrement(?:s|ed)?)\b/gi)) {
    const object = normalized.slice(mutation.index + mutation[0].length);
    if (!soldObject.test(object)) continue;
    const subject = blankCompleteParenthesisPairs(blankCompleteParenthesisPairs(normalized.slice(sentenceStart(normalized, mutation.index), mutation.index).replace(/^\s*Unlike\b[^,]*,\s*/i, ''), /^\s*(?:unlike|which)\b/i)).replace(/\s+(—|–|--|-)\s*(?:(?:unlike|which)\b[^()]*?)\s+\1/gi, ' ').replace(/,\s*(?:(?:unlike|like|except|rather than)\b|which\b)[^,(]*(?:,(?!\s*(?:and|but|while)\b)\s*[^,(]*)*,\s*/gi, ' ');
    const isNegated = isNegatedPredicate(subject);
    const isEventbriteOccupancy = /^\s*(?:the\s+)?Eventbrite(?:['’]s)?\s+(?:CSV\s+)?import(?:er)?\b(?:\s+(?:in|only|still|currently|also|now|already|just|always|even|automatically|simply|often|sometimes))*\s*$/i.test(maskSourceCitations(subject));
    if (!isNegated && !isEventbriteOccupancy) return [rule.message];
  }
  return [];
}
function sha256ApiKeyViolations(candidate, _context, rule) {
  const stale = schedulerSentences(candidate).some((sentence) => {
    let hasApiKeySubject = false;
    return splitTopLevelClauses(sentence).some((clause) => {
      const namesKeyHash = /`?keyHash`?/i.test(clause);
      const namesApiKey = /\b(?:scoped\s+)?API[- ]keys?\b/i.test(clause);
      const hash = /\bhash(?:es|ed|ing)?\b/i.exec(clause);
      const storage = /\bstored?\s+as\b/i.exec(clause);
      const predicateIndex = (hash ?? storage)?.index ?? clause.search(/\bSHA-256\b/i);
      const subjectPrefix = clause.slice(0, predicateIndex < 0 ? clause.length : predicateIndex);
      const hasExplicitSubject = !/^(?:\s*(?:and|but|while)\s+)?(?:(?:also|still|currently|now|already)\s+)*(?:is|are|was|were|be|being|been|will|would|can|could|may|might|must|should|hash(?:es|ed|ing)?|stored?)\b/i.test(subjectPrefix);
      if (namesKeyHash || namesApiKey) hasApiKeySubject = true;
      else if (hasExplicitSubject) hasApiKeySubject = false;
      const claimsSha256Hash = /\bSHA-256\b/i.test(clause) && Boolean(hash || storage || namesKeyHash || /\bdigest\b/i.test(clause));
      if (!hasApiKeySubject || !claimsSha256Hash) return false;
      const predicate = hash ?? storage;
      if (!predicate) return !rule.allowPattern.test(clause);
      if (rule.allowPattern.test(clause) || /\bstored?\s+as\b[^.!?;]*\bnot\s+SHA-256\b/i.test(clause)) return false;
      const prefix = clause.slice(0, predicate.index).replace(/\b(?:be|being|been)\s*$/i, '');
      return !isNegatedPredicate(prefix) && !isNegatedPassivePrefix(prefix);
    });
  });
  return stale ? [rule.message] : [];
}
function analyzeCronCandidate(candidate) {
  const normalized = normalizeMarkdown(candidate).replace(/\((only|exclusively)\)/gi, '$1');
  return { normalized, sentences: schedulerSentences(normalized) };
}
function appositiveVariants(normalized) {
  const variants = [normalized];
  let surrounding = normalized;
  let previous;
  do {
    previous = surrounding;
    surrounding = surrounding
      .replace(/\(([^()]*)\)/g, (_parenthetical, content) => {
        if (/^\s*(?:and|but)\b/i.test(content) || /\b(?:not|except|only|doesn['’]t|isn['’]t|aren['’]t)\b/i.test(content)) return ` ${content} `;
        return ' ';
      })
      .replace(/,\s*([^,]+),\s*/g, ' ');
    if (surrounding !== previous) variants.push(surrounding);
  } while (surrounding !== previous);
  return [...new Set(variants)];
}
function isCronOwnershipViolation(candidate, analysis = analyzeCronCandidate(candidate)) {
  const { normalized: normalizedCandidate, sentences } = analysis;
  if (NO_VERCEL_CRONS.test(normalizedCandidate)) return true;
  if (hasMeetupInngestClaim(normalizedCandidate)) return true;

  const scheduledSentences = appositiveVariants(normalizedCandidate).flatMap((variant) => schedulerSentences(variant));
  const scheduledClaimIsExclusive = scheduledSentences.some((sentence, index) => {
    const clauses = sentence.split(/(?:,|—|\()\s*(?=(?:and\s+)?(?:scheduled\b|Inngest\b|all (?:scheduled\b|crons?\b)))/i);
    return clauses.some((clause) => {
      const claim = scheduledInngestClaim.exec(clause);
      if (!claim) return false;
      const prefix = clause.slice(0, claim.index);
      if (isNegatedPredicate(prefix) || /\bnot(?:\s+all)?\s*$/i.test(prefix)) return false;
      const remainder = clause.slice(claim.index + claim[0].length);
      const proseAfterClaim = remainder.replace(/[*`]/g, '').trim();
      const reminderScope = /^(?:for\s+)?reminders?\b(.*)$/i.exec(proseAfterClaim);
      const scopedToKnownInngestWork = Boolean(reminderScope);
      if (scopedToKnownInngestWork) return false;
      if (
        claim[1] ||
        /^\s*(?:[,—–-]\s*)?only\b/i.test(remainder) ||
        deniesVercelScheduler(remainder)
      ) return true;

      const suppliesVercelScheduler =
        (!normalizedCandidate.includes('|') && !/^\s*\(\s*on\b/i.test(remainder) && isMeetupVercelSentence(remainder)) ||
        (!normalizedCandidate.includes('|') && isGeneralVercelCoScheduling(remainder)) ||
        isMeetupVercelSentence(scheduledSentences[index - 1] ?? '') ||
        isGeneralVercelCoScheduling(scheduledSentences[index - 1] ?? '') ||
        isMeetupVercelSentence(scheduledSentences[index + 1] ?? '') ||
        isGeneralVercelCoScheduling(scheduledSentences[index + 1] ?? '');
      if (suppliesVercelScheduler) return false;
      if (/^[;:]/.test(proseAfterClaim)) return true;

      return true;
    });
  });
  if (scheduledClaimIsExclusive) return true;

  const ownershipCandidates = [
    ...appositiveVariants(normalizedCandidate),
    normalizedCandidate.replace(/[()]/g, ',').replace(/[–—]/g, ','),
    normalizedCandidate.replace(/\(([^()]*)\)/g, (parenthetical, content) =>
      /\b(?:not|except|only|doesn['’]t|isn['’]t|aren['’]t)\b/i.test(content) ? parenthetical : ' '
    ),
    normalizedCandidate.replace(/,\s*(?:including|which|who)\b[^,]*,\s*/gi, ' '),
  ];
  const ownershipClauses = ownershipCandidates.flatMap((ownershipCandidate) =>
    schedulerSentences(ownershipCandidate)
      .flatMap((sentence) => splitTopLevelClauses(sentence))
      .map((clause) => clause.replace(/\s+/g, ' ').trim())
  );
  return ownershipClauses.some((clause) => {
    const exclusive = (
      /\ball (?:scheduled (?:work|jobs?)|crons?)\b.{0,40}\bInngest\b/i.test(clause) ||
      /\bInngest\b.{0,30}\b(?:handles?|owns?|runs?)\b.{0,20}\b(?:all|every)\b.{0,30}\b(?:scheduled (?:work|jobs?)|crons?)\b/i.test(clause)
    );
    const corrected = (
      /\bnot all\b[^.;\n]{0,100}\bInngest\b/i.test(clause) ||
      /\ball (?:scheduled (?:work|jobs?)|crons?)\b[^.;\n]{0,40}\bexcept\b[^.;\n]{0,40}\bInngest\b/i.test(clause) ||
      /\ball (?:scheduled (?:work|jobs?)|crons?)\b\s*\(\s*(?:is|are)\s+not\s*\)[^.;\n]{0,30}\bInngest\b/i.test(clause) ||
      /\bInngest\b[^.;\n]{0,30}\b(?:does not|doesn['’]t|no longer|never|cannot|can['’]t)\b/i.test(clause) ||
      /\ball (?:scheduled (?:work|jobs?)|crons?) (?:is|are)(?:\s+not|n['’]t)\b[^.;\n]{0,30}\bInngest\b/i.test(clause)
    );
    return exclusive && !corrected;
  });
}

function cronOwnershipViolations(candidate, context, rule) {
  const currentCandidate = schedulerSentences(candidate)
    .filter((sentence) => !isCronExempt(sentence))
    .join(' ');
  if (!currentCandidate.trim()) return [];
  return isCronOwnershipViolation(currentCandidate, context.cronAnalysis?.(currentCandidate)) ? [rule.message] : [];
}

function nearestSyncHeading(lines, index) {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const heading = lines[cursor].match(/^\s*#{1,6}\s+(.+?)\s*$/);
    if (!heading) continue;
    return heading[1].match(/\b(?:[A-Z][A-Za-z]*Sync|ESP(?:\s+sync)?)\b/)?.[0] ?? '';
  }
  return '';
}

function staleEspFields(candidate, { lines = [], index = 0 } = {}, { fallbackUnqualifiedDirection = false } = {}) {
  const fields = new Set();
  const inventories = [
    ['direction', /\bdirection\b[^.!?\n]{0,60}\b(?:push|pull)\b[^.!?\n]{0,30}\b(?:push|pull)\b/g],
    ['status', /\bstatus\b[^.!?\n]{0,60}\b(?:success|failed)\b[^.!?\n]{0,30}\b(?:success|failed)\b/g],
  ];

  for (const [field, inventoryPattern] of inventories) {
    for (const match of candidate.matchAll(inventoryPattern)) {
      const values = match[0].match(field === 'direction' ? /\b(?:push|pull)\b/g : /\b(?:success|failed)\b/g) ?? [];
      if (new Set(values).size !== 2) continue;

      const boundaryMatches = [...candidate.matchAll(/[.!?](?=\s|$)/g)]
        .filter((boundary) => boundary.index < match.index);
      const sentenceStart = boundaryMatches.at(-1)?.index + 1 || 0;
      const prefix = candidate.slice(sentenceStart, match.index);
      if (isEspFactExempt(match[0])) continue;

      const sentenceEndOffsets = ['.', '!', '?']
        .map((mark) => candidate.indexOf(mark, match.index + match[0].length))
        .filter((offset) => offset >= 0);
      const sentenceEnd = sentenceEndOffsets.length > 0 ? Math.min(...sentenceEndOffsets) : candidate.length;
      const suffix = candidate.slice(match.index + match[0].length, sentenceEnd);
      const explicitQualifiers = [...suffix.matchAll(/(?:\b(?:for|in|on|via)\s+([A-Z][A-Za-z]*Sync|ESP(?:\s+sync)?)\b|\b(?:and|or)\s+([A-Z][A-Za-z]*Sync|ESP(?:\s+sync)?)\b|\(\s*([A-Z][A-Za-z]*Sync|ESP(?:\s+sync)?)\s*\))/gi)]
        .map((qualifier) => qualifier.slice(1).find(Boolean));
      if (explicitQualifiers.length > 0) {
        if (explicitQualifiers.some((qualifier) => /^(?:EspSync|ESP(?:\s+sync)?)$/i.test(qualifier))) fields.add(field);
        continue;
      }

      const models = [...prefix.matchAll(/\b(?:[A-Z][A-Za-z]*Sync|ESP(?:\s+sync)?)\b/g)];
      const nearestModel = models.at(-1)?.[0] ?? nearestSyncHeading(lines, index);
      if (/^(?:EspSync|ESP(?:\s+sync)?)$/i.test(nearestModel)) {
        fields.add(field);
        continue;
      }
      if (nearestModel) continue;

      if (field === 'direction' && (/^\s*\|/.test(candidate) || fallbackUnqualifiedDirection) && !nearestModel) fields.add(field);
    }
  }

  return [...fields];
}

function staleEspViolations(candidate, context) {
  return staleEspFields(candidate, context).map((field) =>
    `EspSync.${field} values are uppercase in current writers; lowercase ESP ${field} inventories are stale.`
  );
}
function documentationSchemaCompatibilityViolations(candidate, context, rule) {
  const normalized = normalizeMarkdown(candidate);
  const soldRule = RULES.find(({ id }) => id === 'schema-sold-counter');
  if (/`?sold`?.{0,50}\bincremented on purchase\b/i.test(normalized) && soldCounterViolations(normalized, context, soldRule).length > 0) return [rule.message];
  const keyHashRule = RULES.find(({ id }) => id === 'schema-key-hash-sha256');
  if (/`?keyHash`?.{0,50}\bSHA-256\b/i.test(normalized) && sha256ApiKeyViolations(normalized, context, keyHashRule).length > 0) return [rule.message];
  for (const reviewedBy of normalized.matchAll(/`?reviewedBy`?([^.!?;\n]{0,50})\bClerk user ID\b/gi)) if (!isNegatedPredicate(reviewedBy[1])) return [rule.message];
  if (staleEspFields(normalized, context, { fallbackUnqualifiedDirection: true }).includes('direction')) return [rule.message];
  return [];
}
function legacyDocumentationViolations(candidate, _context, rule) {
  if (/\bAttendee\s+1:1\s+NetworkingProfile\b/.test(candidate) || /`?recordType`?[^.!?\n]{0,80}\bregistration\b/.test(candidate) || isLegacyRecordTypeInventory(candidate)) return [rule.message];
  return /\bstatus\b[^.!?\n]{0,60}\b(?:success\b[^.!?\n]{0,30}\bfailed|failed\b[^.!?\n]{0,30}\bsuccess)\b/.test(candidate) ? [rule.message] : [];
}
function legacyRecordTypeInventoryPattern(flags = 'i') { const quote = String.raw`[\x60"'“”‘’]?`; const value = String.raw`${quote}(?:registration|virtual)${quote}`; const separator = String.raw`(?:\s*(?:[/&+]|,\s*(?:and|or)?)\s*|\s+(?:and|or)\s+)`; return new RegExp(String.raw`${quote}recordType${quote}\s*(?:(?:--|[—–:=]|-\s+)\s*|\|\s*)(${value})${separator}(${value})`, flags); } function isLegacyRecordTypeInventory(candidate) { const match = normalizeMarkdown(candidate).match(legacyRecordTypeInventoryPattern()); if (!match) return false; const values = match.slice(1).map((entry) => entry.replace(/[\x60"'“”‘’]/g, '').toLowerCase()); return new Set(values).size === 2; }
function documentationSchemaFactsViolations(candidate, context, rule) { const withoutInventory = normalizeMarkdown(candidate).replace(legacyRecordTypeInventoryPattern('gi'), (inventory, first, second) => { const values = [first, second].map((entry) => entry.replace(/[\x60"'“”‘’]/g, '').toLowerCase()); return new Set(values).size === 2 ? ' '.repeat(inventory.length) : inventory; }); return defaultViolations(rule, withoutInventory, context); }
function defaultViolations(rule, candidate) {
  const clauses = rule.allowPattern ? candidate.split(/(?<=[.;!?])(?:\s+|$)/) : [candidate];
  return clauses.some((clause) =>
    rule.pattern.test(clause) && !rule.allowPattern?.test(clause)
  ) ? [rule.message] : [];
}
function matchesPattern(rule, candidate) {
  rule.pattern.lastIndex = 0;
  return rule.pattern.test(candidate);
}

function continuesWrappedClaim(line, nextLine, rule, sharedContext = {}) {
  const combined = `${line} ${nextLine}`;
  const violations = (candidate) => {
    if (!matchesPattern(rule, candidate)) return [];
    return rule.violations?.(candidate, sharedContext, rule) ?? defaultViolations(rule, candidate);
  };
  const lineViolations = violations(line).length;
  const nextLineViolations = violations(nextLine).length;
  const combinedViolations = violations(combined).length;
  return (
    (lineViolations === 0 && nextLineViolations === 0 && combinedViolations > 0) ||
    ((lineViolations > 0 || nextLineViolations > 0) && combinedViolations === 0)
  );
}

function isSoftWrap(line, nextLine) { if (!line.trim() || !nextLine.trim()) return false; const listItem = line.match(/^(\s*)(?:[-+*]|\d+[.)])\s/); if (listItem) return new RegExp(`^\\s{${listItem[1].length + 2},}\\S`).test(nextLine) && !/^\s*(?:[-+*]|\d+[.)])\s/.test(nextLine); if (/^\s*>/.test(line)) return /^\s*>/.test(nextLine); const startsBlock = /^\s*(?:>|#{1,6}\s|(?:[-+*]|\d+[.)])\s|\|)/; return !startsBlock.test(nextLine) && !/^\s*(?:#{1,6}\s|\|)/.test(line); }
function schedulerBlocks(lines, normalizedLines) {
  const blocks = new Array(lines.length);
  const blockBoundary = /^\s*(?:#{1,6}\s|```|~~~|\||>\s?|(?:[-+*]|\d+[.)])\s)/;
  const schedulerOpening = /\b(?:scheduled\s+(?:work|jobs?)|Meetup\s+sync|meetup\/sync|Inngest|vercel\.json|all\s+(?:scheduled\s+(?:work|jobs?)|crons?))\b/i;
  const schedulerClaim = /\bscheduled\s+(?:work|jobs?).{0,80}\bInngest\b|\b(?:Meetup\s+sync|meetup\/sync)\b.{0,100}\bdaily\s+Inngest\s+function\b|\bvercel\.json\b.{0,80}\bno\s+[`"']?crons?[`"']?\s+key\b|\ball\s+(?:scheduled\s+(?:work|jobs?)|crons?)\b.{0,80}\bInngest\b|\bInngest\b.{0,80}\b(?:all|every)\b.{0,40}\b(?:scheduled\s+(?:work|jobs?)|crons?)\b/i;
  for (let start = 0; start < lines.length; start += 1) {
    if (blocks[start]) continue;
    const opening = lines[start];
    let end = start + 1;
    const list = opening.match(/^(\s*)(?:[-+*]|\d+[.)])\s/);
    const quote = /^\s*>/.test(opening);
    while (opening.trim() && end < lines.length && lines[end].trim()) {
      if (list) {
        if (!new RegExp(`^\\s{${list[1].length + 2},}\\S`).test(lines[end]) || /^\s*(?:[-+*]|\d+[.)])\s/.test(lines[end])) break;
      } else if (quote) {
        if (!/^\s*>/.test(lines[end])) break;
      } else if (blockBoundary.test(lines[end])) break;
      if (
        /[.!?]\s*$/.test(normalizedLines[end - 1]) &&
        schedulerClaim.test(normalizedLines.slice(start, end).join(' ')) &&
        schedulerClaim.test(normalizedLines[end])
      ) break;
      end += 1;
    }
    let candidate = normalizedLines.slice(start, end).join(' ');
    if (
      end > start + 1 &&
      /[.!?]\s*$/.test(normalizedLines[start]) &&
      !schedulerClaim.test(normalizedLines[start]) &&
      schedulerOpening.test(normalizedLines.slice(start + 1, end).join(' '))
    ) {
      end = start + 1;
      candidate = normalizedLines[start];
    }
    if (!schedulerOpening.test(candidate) || /^\s*(?:#{1,6}\s|```|~~~|\|)/.test(opening)) {
      end = start + 1;
      candidate = normalizedLines[start];
    }
    const block = { start, end, candidate };
    for (let index = start; index < end; index += 1) blocks[index] = block;
  }
  return blocks;
}
export function scanText(text, rules = RULES, { honorExemptions = true, instrumentation } = {}) {
  const violations = [];
  const lines = text.split('\n');
  const normalizedLines = lines.map((line) => normalizeMarkdown(line, instrumentation));
  const cronBlocks = schedulerBlocks(lines, normalizedLines);
  if (instrumentation) instrumentation.normalizedLines = normalizedLines.length;
  const cronCache = new Map();
  const cronAnalysis = (candidate) => { if (!cronCache.has(candidate)) { cronCache.set(candidate, analyzeCronCandidate(candidate)); if (instrumentation) instrumentation.cronAnalyses = (instrumentation.cronAnalyses ?? 0) + 1; } return cronCache.get(candidate); };
  const middlewareCache = new Map();
  const middlewareAnalysis = (candidate) => {
    if (!middlewareCache.has(candidate)) middlewareCache.set(candidate, analyzeMiddlewareCandidate(candidate, instrumentation));
    return middlewareCache.get(candidate);
  };
  const continuationCache = new Map();
  const continuationAt = (index, ruleIndex, rule, sharedContext) => {
    if (!rule.continues || index < 0 || index >= lines.length) return false;
    const key = `${ruleIndex}:${index}`;
    if (continuationCache.has(key)) {
      if (instrumentation) instrumentation.continuationCacheHits = (instrumentation.continuationCacheHits ?? 0) + 1;
      return continuationCache.get(key);
    }
    const line = normalizedLines[index];
    const nextLine = normalizedLines[index + 1] ?? '';
    const matches = matchesPattern(rule, `${line} ${nextLine}`);
    const hookVerdict = matches && Boolean(rule.continues(line, nextLine, rule, sharedContext));
    const verdict = isSoftWrap(lines[index], lines[index + 1] ?? '') && hookVerdict;
    continuationCache.set(key, verdict);
    if (instrumentation) instrumentation.continuationEvaluations = (instrumentation.continuationEvaluations ?? 0) + 1;
    return verdict;
  };
  for (const [index, line] of lines.entries()) {
    const normalizedLine = normalizedLines[index];
    const nextLine = normalizedLines[index + 1] ?? '';
    for (const [ruleIndex, rule] of rules.entries()) {
      if (rule.enabled === false) continue;
      const exempt = rule.exempt ?? isExempt;
      if (rule.id !== 'cron-ownership' && honorExemptions && (exempt === isExempt ? isNormalizedExempt(normalizedLine) : exempt(normalizedLine))) continue;
      const sharedContext = { cronAnalysis, middlewareAnalysis };
      if (rule.id === 'cron-ownership') {
        const block = cronBlocks[index];
        if (block.start !== index || !matchesPattern(rule, block.candidate)) continue;
        const context = { lines, index, usesNextLine: block.end > index + 1, cronAnalysis, middlewareAnalysis };
        const messages = rule.violations?.(block.candidate, context, rule) ?? defaultViolations(rule, block.candidate, context);
        for (const message of messages) violations.push({ line: index + 1, ruleId: rule.id, message, text: line.trim().slice(0, 120) });
        continue;
      }
      const previousContinues = continuationAt(index - 1, ruleIndex, rule, sharedContext);

      const combined = `${normalizedLine} ${nextLine}`;
      const lineMatches = matchesPattern(rule, normalizedLine);
      const combinedMatches = Boolean(rule.continues) && matchesPattern(rule, combined);
      if (!lineMatches && !combinedMatches) continue;

      let candidate = normalizedLine;
      let usesNextLine = false;
      const continues = continuationAt(index, ruleIndex, rule, sharedContext);
      if (previousContinues && !continues) continue;
      if (continues) {
        if (!honorExemptions || !(exempt === isExempt ? isNormalizedExempt(nextLine) : exempt(nextLine))) {
          candidate = combined;
          usesNextLine = true;
        }
      }

      const context = { lines, index, usesNextLine, cronAnalysis, middlewareAnalysis };
      if (!matchesPattern(rule, candidate)) continue;
      const messages = rule.violations?.(candidate, context, rule) ?? defaultViolations(rule, candidate);
      for (const message of messages) {
        violations.push({
          line: index + 1,
          ruleId: rule.id,
          message,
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
  if (VERCEL_FACTS.diagnostic) {
    failures.push({ file: 'vercel.json', line: 1, ruleId: 'vercel-config', message: VERCEL_FACTS.diagnostic, text: '' });
  }
  for (const file of targets()) {
    const rel = relative(ROOT, file);
    if (SELF_EXEMPT.has(rel)) continue;
    const text = readOptionalText(file);
    if (text === null) continue;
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
