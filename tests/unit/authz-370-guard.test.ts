/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * The-AIE/Conference-OS#370 — per-export authorization port for the
 * remaining per-event organizer trees (part 4). The regex splitter
 * checks the exact ref on `export function` bodies. It is not the
 * authority for "is this export guarded": it misses
 * `export const x = async () => ...` and it accepts a guard inside
 * `if (false)`. That authority is analyzeSource / assessFunction from
 * scripts/check-server-action-guards.mjs. A parser violation on a
 * ported file that is not in the baseline fails. "Cannot evaluate"
 * (fatal parse error, missing catalog) throws.
 *
 * Part 3 trees (tickets, ce-readiness, attendance, invites, expenses,
 * community-partners) are not scanned. This file grows one tree at a time.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import baselineJson from '../../scripts/server-action-guards.baseline.json';
import {
  analyzeSource as analyzeSourceUntyped,
  assessFunction as assessFunctionUntyped,
} from '../../scripts/check-server-action-guards.mjs';

const repoRoot = process.cwd();

type GuardViolation = {
  function: string;
  code: string;
  detail: string;
};

type AnalyzeResult = {
  fatal: Array<{ code: string; detail?: string; function?: string }>;
  violations: GuardViolation[];
  actions: string[];
};

type AssessResult = {
  fatal: Array<{ code: string; detail?: string }>;
  problem: { code: string; detail: string } | null;
};

function analyzeSource(fileName: string, text: string): AnalyzeResult {
  return analyzeSourceUntyped(fileName, text) as AnalyzeResult;
}

function assessFunction(fileName: string, text: string, functionName: string): AssessResult {
  return assessFunctionUntyped(fileName, text, functionName) as AssessResult;
}

const BASELINE_KEYS = new Set(
  (baselineJson as { entries: Array<{ file: string; function: string }> }).entries.map(
    (entry) => `${entry.file}\0${entry.function}`,
  ),
);

const PART3 = [
  'tickets',
  'ce-readiness',
  'attendance',
  'invites',
  'expenses',
  'community-partners',
] as const;

const VIRTUAL = 'src/app/(admin)/organizer/events/[slug]/virtual';
const VIRTUAL_ACTIONS = `${VIRTUAL}/actions.ts`;
const VIRTUAL_CSV = `${VIRTUAL}/csv-import-actions.ts`;
const ESP = 'src/app/(admin)/organizer/events/[slug]/esp';
const ESP_ACTIONS = `${ESP}/actions.ts`;
const ESP_CFP = `${ESP}/actions/cfp-submission-tags.ts`;
const ESP_PAGE = `${ESP}/page.tsx`;
const SEGMENTS = 'src/app/(admin)/organizer/events/[slug]/segments';
const SEGMENTS_ACTIONS = `${SEGMENTS}/actions.ts`;
const MEDIA = 'src/app/(admin)/organizer/events/[slug]/media';
const MEDIA_KIT = `${MEDIA}/kit-actions.ts`;
const MEDIA_PAGE = `${MEDIA}/page.tsx`;
const MESSAGING = 'src/app/(admin)/organizer/events/[slug]/messaging';
const MESSAGING_ACTIONS = `${MESSAGING}/actions.ts`;
const PULL_QUOTES = 'src/app/(admin)/organizer/events/[slug]/pull-quotes';
const PULL_QUOTES_ACTIONS = `${PULL_QUOTES}/actions.ts`;
const VOLUNTEERS = 'src/app/(admin)/organizer/events/[slug]/volunteers';
const VOLUNTEERS_ACTIONS = `${VOLUNTEERS}/actions.ts`;
const PROJECTS = 'src/app/(admin)/organizer/events/[slug]/projects';
const PROJECTS_ACTIONS = `${PROJECTS}/actions.ts`;
const VENDORS = 'src/app/(admin)/organizer/events/[slug]/vendors';
const VENDORS_ACTIONS = `${VENDORS}/actions.ts`;
const REVIEWS = 'src/app/(admin)/organizer/events/[slug]/reviews';
const REVIEWS_ACTIONS = `${REVIEWS}/actions.ts`;
const OFFSITE = 'src/app/(admin)/organizer/events/[slug]/offsite-events';
const OFFSITE_ACTIONS = `${OFFSITE}/actions.ts`;
const REPORTS = 'src/app/(admin)/organizer/events/[slug]/reports';
const REPORTS_ACTIONS = `${REPORTS}/actions.ts`;
const LEAD_CAPTURE = 'src/app/(admin)/organizer/events/[slug]/lead-capture';
const LEAD_CAPTURE_ACTIONS = `${LEAD_CAPTURE}/actions.ts`;
const INTEGRATIONS = 'src/app/(admin)/organizer/events/[slug]/integrations';
const INTEGRATIONS_ACTIONS = `${INTEGRATIONS}/actions.ts`;
const INTEGRATIONS_PAGE = `${INTEGRATIONS}/page.tsx`;
const ANALYTICS = 'src/app/(admin)/organizer/events/[slug]/analytics';
const ANALYTICS_ACTIONS = `${ANALYTICS}/actions.ts`;
const SEARCH = 'src/app/(admin)/organizer/events/[slug]/search';
const SEARCH_PAGE = `${SEARCH}/page.tsx`;
const REVENUE = 'src/app/(admin)/organizer/events/[slug]/revenue';
const REVENUE_ACTIONS = `${REVENUE}/actions.ts`;
const RECAP = 'src/app/(admin)/organizer/events/[slug]/recap';
const RECAP_ACTIONS = `${RECAP}/actions.ts`;
const MODERATION = 'src/app/(admin)/organizer/events/[slug]/moderation';
const MODERATION_ACTIONS = `${MODERATION}/actions.ts`;
const MEDIA_PARTNERS = 'src/app/(admin)/organizer/events/[slug]/media-partners';
const MEDIA_PARTNERS_PAGE = `${MEDIA_PARTNERS}/page.tsx`;
const CFP = 'src/app/(admin)/organizer/events/[slug]/cfp';
const CFP_REVIEWER_ACTIONS = `${CFP}/reviewer-actions.ts`;

/** Trees this part has ported. Part 3 is never added. */
const TREES = [
  VIRTUAL,
  ESP,
  SEGMENTS,
  MEDIA,
  MESSAGING,
  PULL_QUOTES,
  VOLUNTEERS,
  PROJECTS,
  VENDORS,
  REVIEWS,
  OFFSITE,
  REPORTS,
  LEAD_CAPTURE,
  INTEGRATIONS,
  ANALYTICS,
  SEARCH,
  REVENUE,
  RECAP,
  MODERATION,
  MEDIA_PARTNERS,
  CFP,
];

const SESSION_REF =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*resource:\s*'session'\s*,\s*id:\s*sessionId\s*\}\s*\)/;
const SITE_ADMIN = /await requireSiteAdmin\(\s*\)/;
const EVENT_SLUG_BINDING =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug\s*\}\s*\)/;
const EVENT_SLUG_PARAM =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/;
const DQ_EVENT_SLUG_PARAM =
  /await requireEventPermission\(\s*"event:manage"\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/;
const DQ_EVENT_SLUG_BINDING =
  /await requireEventPermission\(\s*"event:manage"\s*,\s*\{\s*eventSlug\s*\}\s*\)/;
const EVENT_ID_BINDING =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId\s*\}\s*\)/;
const EVENT_ID_CATCH =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId\s*\}\s*\)\.catch\(\(\)\s*=>\s*null\)/;
const ESP_EVENT_SLUG_CATCH =
  /await requireEventPermission\(\s*"event:manage"\s*,\s*\{\s*eventSlug\s*\}\s*\)\.catch\(\(\)\s*=>\s*null\)/;
const ESP_UNDERSCORE_SLUG_CATCH =
  /await requireEventPermission\(\s*"event:manage"\s*,\s*\{\s*eventSlug:\s*_eventSlug\s*\}\s*\)\.catch\(\(\)\s*=>\s*null\)/;
const ESP_PAGE_GUARD =
  /await requireEventPermission\(\s*"event:manage"\s*,\s*\{\s*eventSlug:\s*params\.slug\s*\}\s*\)/;
const INPUT_EVENT_SLUG =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug:\s*input\.eventSlug\s*\}\s*\)/;
const INPUT_EVENT_ID =
  /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId:\s*input\.eventId\s*\}\s*\)/;
const DEMO_GATE_FIRST = /await requireAdminOrDemoEvent\(slug\)/;
const SEGMENT_READ_FIRST = /await authorizeSegmentRead\(slug\)/;

/**
 * A RegExp must match the export body and its first await (the guard runs
 * first). A record matches `body` anywhere in the export and `first` on the
 * first await, for a guard that stays after an existing demo check.
 */
type GuardRecord = RegExp | { first: RegExp; body: RegExp };

function asGuardRecord(pattern: GuardRecord): { first: RegExp; body: RegExp } {
  if (pattern instanceof RegExp) return { first: pattern, body: pattern };
  return pattern;
}

const VIRTUAL_CATALOG: Record<string, RegExp> = {
  createVirtualSession: SESSION_REF,
  updateVirtualSession: SITE_ADMIN,
  updateVirtualSessionStatus: SITE_ADMIN,
  getVirtualRegistrations: SITE_ADMIN,
  recordAttendance: SITE_ADMIN,
  deleteVirtualSession: SITE_ADMIN,
  getBeehiivWebinarUiStatus: EVENT_SLUG_BINDING,
  createBeehiivWebinarForSession: SESSION_REF,
  linkBeehiivWebinarToSession: SESSION_REF,
  listBeehiivWebinarsForPicker: SITE_ADMIN,
  setVirtualLinkOnlyMode: EVENT_ID_BINDING,
  previewWebinarRegistrantCsvAction: EVENT_SLUG_PARAM,
  commitWebinarRegistrantCsvAction: EVENT_SLUG_PARAM,
};

const ESP_CATALOG: Record<string, RegExp> = {
  updateEspConfigAction: ESP_UNDERSCORE_SLUG_CATCH,
  testBeehiivConnectionAction: ESP_EVENT_SLUG_CATCH,
  bulkSyncAction: ESP_EVENT_SLUG_CATCH,
  getBeehiivFieldMappingConfigAction: ESP_EVENT_SLUG_CATCH,
  saveBeehiivFieldMappingsAction: ESP_EVENT_SLUG_CATCH,
  getBeehiivSignupRoutingConfigAction: ESP_EVENT_SLUG_CATCH,
  saveBeehiivSignupRoutingAction: ESP_EVENT_SLUG_CATCH,
  saveBeehiivCfpSubmissionTagsAction: ESP_EVENT_SLUG_CATCH,
};

const SEGMENTS_CATALOG: Record<string, GuardRecord> = {
  // #388 hoists requireAdminOrDemoEvent so the guard checker sees it before
  // the demo helper. The helper and the event permission stay in the body.
  createSegmentAction: {
    first: DEMO_GATE_FIRST,
    body: /await demoWriteRejection\(slug\)[\s\S]*await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventId\s*\}\s*\)/,
  },
  updateSegmentAction: {
    first: DEMO_GATE_FIRST,
    body: /await demoWriteRejection\(slug\)[\s\S]*await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/,
  },
  deleteSegmentAction: {
    first: DEMO_GATE_FIRST,
    body: /await demoWriteRejection\(slug\)[\s\S]*await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/,
  },
  pushSegmentToCrmAction: {
    first: DEMO_GATE_FIRST,
    body: /await demoWriteRejection\(slug\)[\s\S]*await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/,
  },
  previewSegmentCountAction: { first: DEMO_GATE_FIRST, body: SEGMENT_READ_FIRST },
  querySegmentMatchesAction: { first: DEMO_GATE_FIRST, body: SEGMENT_READ_FIRST },
};

const MEDIA_CATALOG: Record<string, RegExp> = {
  updatePressKitBoilerplate: EVENT_SLUG_PARAM,
  addMediaResourceFile: EVENT_SLUG_PARAM,
  setMediaResourceFilePublished: EVENT_SLUG_PARAM,
  deleteMediaResourceFile: EVENT_SLUG_PARAM,
};

const PULL_QUOTES_CATALOG: Record<string, RegExp> = {
  extractSessionPullQuotes: INPUT_EVENT_SLUG,
  updateSessionPullQuote: INPUT_EVENT_SLUG,
  createManualPullQuote: INPUT_EVENT_SLUG,
  deleteSessionPullQuote: EVENT_SLUG_BINDING,
};

const VOLUNTEERS_CATALOG: Record<string, RegExp> = {
  createVolunteerNeedAction: EVENT_ID_BINDING,
  updateVolunteerNeedAction: EVENT_SLUG_PARAM,
  deleteVolunteerNeedAction: EVENT_SLUG_PARAM,
  updateVolunteerSignupStatusAction: EVENT_SLUG_PARAM,
};

const VENDORS_CATALOG: Record<string, RegExp> = {
  createVendorAction: EVENT_ID_BINDING,
  updateVendorAction: EVENT_SLUG_PARAM,
  deleteVendorAction: EVENT_SLUG_PARAM,
};

const REVIEWS_CATALOG: Record<string, RegExp> = {
  setEventReviewStatus: EVENT_SLUG_BINDING,
  toggleEventReviewHighlight: EVENT_SLUG_BINDING,
  deleteEventReview: EVENT_SLUG_BINDING,
};

const OFFSITE_CATALOG: Record<string, RegExp> = {
  createOffsiteEventAction: EVENT_ID_BINDING,
  updateOffsiteEventAction: EVENT_SLUG_PARAM,
  deleteOffsiteEventAction: EVENT_SLUG_PARAM,
};

const REPORTS_CATALOG: Record<string, RegExp> = {
  generateReportAction: ESP_EVENT_SLUG_CATCH,
  sendReportAction: ESP_EVENT_SLUG_CATCH,
};

const REPORT_PREVIEW_ACTIONS = `${REPORTS}/report-actions.ts`;
const REPORT_PREVIEW_CATALOG: Record<string, RegExp> = {
  previewReportAction:
    /await requireEventPermission\(\s*"event:manage"\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)\.catch\(\(\)\s*=>\s*null\)/,
};

const LEAD_CAPTURE_CATALOG: Record<string, RegExp> = {
  issueBoothStaffTokenAction: DQ_EVENT_SLUG_PARAM,
  revokeBoothStaffTokenAction: DQ_EVENT_SLUG_PARAM,
};

const ANALYTICS_CATALOG: Record<string, RegExp> = {
  getAnalyticsPnlSummary: EVENT_ID_BINDING,
  getAnalyticsData: EVENT_ID_BINDING,
};

const REVENUE_CATALOG: Record<string, RegExp> = {
  setRevenueTargetAction: EVENT_ID_BINDING,
};

const MODERATION_CATALOG: Record<string, RegExp> = {
  resolvePeerMessageReportAction: INPUT_EVENT_SLUG,
};

const MESSAGING_CATALOG: Record<string, RegExp> = {
  sendBroadcast: INPUT_EVENT_ID,
  sendTestBroadcast: INPUT_EVENT_ID,
  previewBroadcastAudience: INPUT_EVENT_ID,
  searchMessagingAttendees: INPUT_EVENT_ID,
};

const CATALOGS: Record<string, Record<string, GuardRecord>> = {
  [VIRTUAL_ACTIONS]: VIRTUAL_CATALOG,
  [VIRTUAL_CSV]: VIRTUAL_CATALOG,
  [ESP_ACTIONS]: ESP_CATALOG,
  [ESP_CFP]: ESP_CATALOG,
  [SEGMENTS_ACTIONS]: SEGMENTS_CATALOG,
  [MEDIA_KIT]: MEDIA_CATALOG,
  [MESSAGING_ACTIONS]: MESSAGING_CATALOG,
  [PULL_QUOTES_ACTIONS]: PULL_QUOTES_CATALOG,
  [VOLUNTEERS_ACTIONS]: VOLUNTEERS_CATALOG,
  [VENDORS_ACTIONS]: VENDORS_CATALOG,
  [REVIEWS_ACTIONS]: REVIEWS_CATALOG,
  [OFFSITE_ACTIONS]: OFFSITE_CATALOG,
  [REPORTS_ACTIONS]: REPORTS_CATALOG,
  [REPORT_PREVIEW_ACTIONS]: REPORT_PREVIEW_CATALOG,
  [LEAD_CAPTURE_ACTIONS]: LEAD_CAPTURE_CATALOG,
  [ANALYTICS_ACTIONS]: ANALYTICS_CATALOG,
  [REVENUE_ACTIONS]: REVENUE_CATALOG,
  [MODERATION_ACTIONS]: MODERATION_CATALOG,
};

type Fn = { name: string; body: string };

function exportedFunctionBodies(source: string): Fn[] {
  const starts = [
    ...source.matchAll(/^export (?:default )?(?:async )?function (\w+)/gm),
  ].map((match) => ({ name: match[1]!, index: match.index! }));
  return starts.map((start, index) => ({
    name: start.name,
    body: source.slice(start.index, starts[index + 1]?.index ?? source.length),
  }));
}

function walk(rel: string): string[] {
  const abs = join(repoRoot, rel);
  const out: string[] = [];
  for (const entry of readdirSync(abs)) {
    const child = join(abs, entry);
    const relChild = join(rel, entry);
    if (statSync(child).isDirectory()) {
      out.push(...walk(relChild));
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(relChild);
    }
  }
  return out;
}

function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), 'utf8');
}

function requireAdminHits(rel: string, source: string): string[] {
  const hits: string[] = [];
  source.split('\n').forEach((line, index) => {
    if (line.includes('requireAdmin(')) {
      hits.push(`${rel}:${index + 1}:${line.trim()}`);
    }
  });
  return hits;
}

function serverActionFiles(): string[] {
  return TREES.flatMap(walk).filter((rel) => /['"]use server['"]/.test(read(rel)));
}

function parameterList(body: string): string {
  const paren = body.indexOf('(');
  let depth = 0;
  for (let i = paren; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')') {
      depth -= 1;
      if (depth === 0) return body.slice(0, i + 1);
    }
  }
  throw new Error(`unbalanced parameters in ${body.slice(0, 80)}`);
}

function functionBody(body: string): string {
  const params = parameterList(body);
  const brace = body.indexOf('{', params.length);
  if (brace < 0) throw new Error(`no body in ${body.slice(0, 80)}`);
  return body.slice(brace);
}

/** The first `await` statement only. A later guard on the next line does not count. */
function firstAwaitStatement(inner: string): string {
  const awaitAt = inner.search(/\bawait\b/);
  if (awaitAt < 0) return '';
  let depth = 0;
  for (let i = awaitAt; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
    else if (ch === ';' && depth === 0) return inner.slice(awaitAt, i);
  }
  return inner.slice(awaitAt);
}

function isPublicMarked(source: string, body: string): boolean {
  const at = source.indexOf(body);
  if (at < 0) throw new Error('export body is not in the source — cannot evaluate');
  const previous = source.slice(0, at).trimEnd().split('\n').at(-1) ?? '';
  return /^\/\/\s*server-action-guard:\s*public\s+\u2014\s+\S/.test(previous.trim());
}

function assertParses(source: string, kind: ts.ScriptKind = ts.ScriptKind.TS): void {
  // parseDiagnostics is @internal on SourceFile and is absent from the public type.
  // A missing list is not a clean parse — "cannot evaluate" must fail.
  const file = ts.createSourceFile(
    kind === ts.ScriptKind.TSX ? 'guard.tsx' : 'guard.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  ) as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  if (!file.parseDiagnostics) {
    throw new Error('parser produced no diagnostics list — cannot evaluate');
  }
  expect(file.parseDiagnostics).toEqual([]);
}

/**
 * Empty list means every non-public export is guarded and the guard is the
 * first await. A non-empty list names the export. Throws when the source
 * cannot be split — "cannot evaluate" is not "guarded".
 */
function unguardedExports(source: string, catalog: Record<string, GuardRecord>): string[] {
  const fns = exportedFunctionBodies(source);
  if (fns.length === 0) {
    throw new Error('no exported functions — cannot evaluate the guard');
  }
  const violations: string[] = [];
  for (const fn of fns) {
    if (isPublicMarked(source, fn.body)) continue;
    const pattern = catalog[fn.name];
    if (!pattern) {
      violations.push(`${fn.name}: no expected guard`);
      continue;
    }
    const record = asGuardRecord(pattern);
    if (!record.body.test(fn.body)) {
      violations.push(`${fn.name}: missing ${record.body}`);
      continue;
    }
    const statement = firstAwaitStatement(functionBody(fn.body));
    if (!statement) {
      violations.push(`${fn.name}: no await — guard cannot be shown to run first`);
      continue;
    }
    if (!record.first.test(statement)) {
      violations.push(`${fn.name}: first await is not ${record.first} (${statement.trim()})`);
    }
  }
  return violations;
}

function replaceExport(
  source: string,
  name: string,
  edit: (body: string) => string,
): string {
  const fns = exportedFunctionBodies(source);
  const fn = fns.find((item) => item.name === name);
  if (!fn) throw new Error(`missing export ${name}`);
  const start = source.indexOf(fn.body);
  const next = edit(fn.body);
  if (next === fn.body) throw new Error(`mutation did not change ${name}`);
  return source.slice(0, start) + next + source.slice(start + fn.body.length);
}

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  dbCalls: [] as string[],
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, model) {
        if (typeof model !== 'string' || model === 'then') return undefined;
        return new Proxy(
          {},
          {
            get(_target2, method) {
              if (typeof method !== 'string' || method === 'then') return undefined;
              return () => {
                mocks.dbCalls.push(`${model}.${method}`);
                return Promise.resolve(null);
              };
            },
          },
        );
      },
    },
  ),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: vi.fn(async () => undefined),
}));
vi.mock('@/lib/esp/beehiiv-webinars', () => ({
  createBeehiivWebinarsClient: () => ({
    listWebinars: async () => ({ status: 'not_configured', message: 'no' }),
    createWebinar: async () => ({ status: 'not_configured', message: 'no' }),
    getWebinar: async () => ({ status: 'not_configured', message: 'no' }),
  }),
  getBeehiivWebinarsEnvStatus: () => 'not_configured',
  isBeehiivWebinarOperationSupported: () => false,
  isBeehiivWebinarsConfigured: () => false,
}));

import {
  commitWebinarRegistrantCsvAction,
  previewWebinarRegistrantCsvAction,
} from '@/app/(admin)/organizer/events/[slug]/virtual/csv-import-actions';
import {
  createBeehiivWebinarForSession,
  createVirtualSession,
  deleteVirtualSession,
  getBeehiivWebinarUiStatus,
  getVirtualRegistrations,
  linkBeehiivWebinarToSession,
  listBeehiivWebinarsForPicker,
  recordAttendance,
  setVirtualLinkOnlyMode,
  updateVirtualSession,
  updateVirtualSessionStatus,
} from '@/app/(admin)/organizer/events/[slug]/virtual/actions';

const SESSION_CALL = {
  resource: 'session',
  id: 'session-1',
} as const;

const VIRTUAL_CALLS: Array<{
  name: string;
  call: () => Promise<unknown>;
  assertRef: () => void;
}> = [
  {
    name: 'createVirtualSession',
    call: () => createVirtualSession('session-1', { provider: 'CUSTOM_RTMP' }),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', SESSION_CALL);
    },
  },
  {
    name: 'updateVirtualSession',
    call: () => updateVirtualSession('vs-1', {}),
    assertRef: () => {
      expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    },
  },
  {
    name: 'updateVirtualSessionStatus',
    call: () => updateVirtualSessionStatus('vs-1', 'SCHEDULED'),
    assertRef: () => {
      expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    },
  },
  {
    name: 'getVirtualRegistrations',
    call: () => getVirtualRegistrations('vs-1'),
    assertRef: () => {
      expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    },
  },
  {
    name: 'recordAttendance',
    call: () =>
      recordAttendance('vs-1', null, {
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      }),
    assertRef: () => {
      expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    },
  },
  {
    name: 'deleteVirtualSession',
    call: () => deleteVirtualSession('vs-1'),
    assertRef: () => {
      expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    },
  },
  {
    name: 'getBeehiivWebinarUiStatus',
    call: () => getBeehiivWebinarUiStatus('example-conf'),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
        eventSlug: 'example-conf',
      });
    },
  },
  {
    name: 'createBeehiivWebinarForSession',
    call: () => createBeehiivWebinarForSession('session-1'),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', SESSION_CALL);
    },
  },
  {
    name: 'linkBeehiivWebinarToSession',
    call: () => linkBeehiivWebinarToSession('session-1', 'web_1'),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', SESSION_CALL);
    },
  },
  {
    name: 'listBeehiivWebinarsForPicker',
    call: () => listBeehiivWebinarsForPicker(),
    assertRef: () => {
      expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    },
  },
  {
    name: 'setVirtualLinkOnlyMode',
    call: () => setVirtualLinkOnlyMode('evt-1', true),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
        eventId: 'evt-1',
      });
    },
  },
  {
    name: 'previewWebinarRegistrantCsvAction',
    call: () => previewWebinarRegistrantCsvAction('example-conf', 'vs-1', 'email\nada@example.com\n'),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
        eventSlug: 'example-conf',
      });
    },
  },
  {
    name: 'commitWebinarRegistrantCsvAction',
    call: () => commitWebinarRegistrantCsvAction('example-conf', 'vs-1', 'email\nada@example.com\n'),
    assertRef: () => {
      expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
        eventSlug: 'example-conf',
      });
    },
  },
];

describe('authz part 4 guard position (#370)', () => {
  test('scan roots are the ported part-4 prefixes and never part 3', () => {
    expect(TREES).toEqual([
      VIRTUAL,
      ESP,
      SEGMENTS,
      MEDIA,
      MESSAGING,
      PULL_QUOTES,
      VOLUNTEERS,
      PROJECTS,
      VENDORS,
      REVIEWS,
      OFFSITE,
      REPORTS,
      LEAD_CAPTURE,
      INTEGRATIONS,
      ANALYTICS,
      SEARCH,
      REVENUE,
      RECAP,
      MODERATION,
      MEDIA_PARTNERS,
      CFP,
    ]);
    const files = TREES.flatMap(walk);
    expect(files.length).toBeGreaterThan(0);
    for (const rel of files) {
      expect(TREES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))).toBe(true);
      expect(rel.includes('/tests/')).toBe(false);
      for (const banned of PART3) {
        expect(rel.includes(`/${banned}/`)).toBe(false);
      }
    }
  });

  test('ported trees contain zero requireAdmin( calls', () => {
    const files = TREES.flatMap(walk);
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((rel) => requireAdminHits(rel, read(rel)));
    expect(hits).toEqual([]);
  });

  test('injecting requireAdmin( into a ported file is reported', () => {
    const source = read(VIRTUAL_ACTIONS);
    const mutated = source.replace(
      "await requireEventPermission('event:manage', { eventId });",
      'await requireAdmin();',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const hits = requireAdminHits(VIRTUAL_ACTIONS, mutated);
    expect(hits.join('\n')).toContain(`${VIRTUAL_ACTIONS}:`);
    expect(hits.join('\n')).toContain('requireAdmin(');
    expect(requireAdminHits(VIRTUAL_ACTIONS, source)).toEqual([]);
  });

  test('every use-server export is guarded before its first await', () => {
    const files = serverActionFiles();
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const rel of files) {
      const source = read(rel);
      const catalog = CATALOGS[rel];
      if (!catalog) {
        // A use-server file in a ported tree that this part did not
        // catalog must not still call requireAdmin. The parser test
        // below still evaluates it. Skipping the ref catalog without
        // that check would hide an unported call.
        if (source.includes('requireAdmin(')) {
          throw new Error(`${rel} still calls requireAdmin and has no guard catalog — cannot evaluate`);
        }
        continue;
      }
      const violations = unguardedExports(source, catalog);
      expect(violations, violations.join('\n')).toEqual([]);
    }
  });

  test('the parser checker reports no new unguarded action in a ported tree', () => {
    const files = serverActionFiles();
    expect(files.length).toBeGreaterThanOrEqual(2);
    const unexpected: string[] = [];
    for (const rel of files) {
      const source = read(rel);
      const catalog = CATALOGS[rel];
      const result = analyzeSource(rel, source);
      if (result.fatal.length > 0) {
        throw new Error(`${rel} cannot be evaluated: ${JSON.stringify(result.fatal)}`);
      }
      for (const violation of result.violations) {
        if (!BASELINE_KEYS.has(`${rel}\0${violation.function}`)) {
          unexpected.push(`${rel} ${violation.function} ${violation.code}`);
        }
      }
      if (!catalog) {
        if (source.includes('requireAdmin(')) {
          throw new Error(`${rel} still calls requireAdmin and has no guard catalog — cannot evaluate`);
        }
        continue;
      }
      const regexNames = new Set(exportedFunctionBodies(source).map((fn) => fn.name));
      for (const action of result.actions) {
        if (!regexNames.has(action) && !(action in catalog)) {
          unexpected.push(
            `${rel} ${action} is an action the regex splitter missed and the catalog does not name`,
          );
        }
      }
    }
    expect(unexpected).toEqual([]);
  });

  test('parser names an unguarded arrow export that the regex splitter misses', () => {
    const source = `"use server";
import { requireEventPermission } from "@/lib/event-permission";
export async function kept() {
  await requireEventPermission("event:manage", { eventSlug: "jam" });
}
export const dropped = async () => {
  return 1;
};
`;
    assertParses(source);
    const regexNames = exportedFunctionBodies(source).map((fn) => fn.name);
    expect(regexNames).toEqual(['kept']);
    expect(regexNames).not.toContain('dropped');
    const result = analyzeSource('src/mixed-module.ts', source);
    expect(result.fatal).toEqual([]);
    const dropped = result.violations.find((violation) => violation.function === 'dropped');
    if (!dropped) throw new Error('mixed module was not evaluated — cannot treat that as guarded');
    expect(dropped.code).toBe('missing-guard');
    expect(result.violations.some((violation) => violation.function === 'kept')).toBe(false);
    const assessed = assessFunction('src/mixed-module.ts', source, 'dropped');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem?.code).toBe('missing-guard');
  });

  test('parser rejects a guard inside if(false) that the regex first-await accepts', () => {
    const source = `"use server";
import { requireEventPermission } from "@/lib/event-permission";
export async function saveThing() {
  if (false) {
    await requireEventPermission("event:manage", { eventSlug: "jam" });
  }
  return 1;
};
`;
    assertParses(source);
    const fn = exportedFunctionBodies(source).find((item) => item.name === 'saveThing');
    if (!fn) throw new Error('saveThing missing — cannot evaluate');
    const statement = firstAwaitStatement(functionBody(fn.body));
    expect(statement).toMatch(/requireEventPermission/);
    const result = analyzeSource('src/dead-guard.ts', source);
    expect(result.fatal).toEqual([]);
    expect(result.violations.map((violation) => violation.function)).toEqual(['saveThing']);
    expect(result.violations[0]?.code).toBe('conditional-await');
    const assessed = assessFunction('src/dead-guard.ts', source, 'saveThing');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem?.code).toBe('conditional-await');
  });

  test('dropping the guard from recordAttendance names that export', () => {
    const source = read(VIRTUAL_ACTIONS);
    const violationsBefore = unguardedExports(source, VIRTUAL_CATALOG);
    expect(violationsBefore).toEqual([]);
    const mutated = replaceExport(source, 'recordAttendance', (body) =>
      body.replace(/await requireSiteAdmin\(\);\n/, ''),
    );
    assertParses(mutated);
    expect(mutated).toMatch(/export async function recordAttendance/);
    const violations = unguardedExports(mutated, VIRTUAL_CATALOG);
    expect(violations.join('\n')).toMatch(/recordAttendance/);
    expect(violations.some((item) => item.startsWith('createVirtualSession'))).toBe(false);
    expect(violations.some((item) => item.startsWith('setVirtualLinkOnlyMode'))).toBe(false);
  });

  test('replacing the session ref with requireSiteAdmin names createVirtualSession', () => {
    const source = read(VIRTUAL_ACTIONS);
    const mutated = replaceExport(source, 'createVirtualSession', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ resource: 'session', id: sessionId \}\);/,
        'await requireSiteAdmin();',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, VIRTUAL_CATALOG);
    expect(violations.join('\n')).toMatch(/createVirtualSession/);
    expect(violations.some((item) => item.startsWith('updateVirtualSession'))).toBe(false);
  });

  test('moving setVirtualLinkOnlyMode guard below the event read names that export', () => {
    const source = read(VIRTUAL_ACTIONS);
    const mutated = replaceExport(source, 'setVirtualLinkOnlyMode', (body) =>
      body.replace(
        /(await requireEventPermission\('event:manage', \{ eventId \}\);\n)(\s*const event = await prisma\.event\.findUnique\([\s\S]*?\);\n)/,
        '$2$1',
      ),
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const violations = unguardedExports(mutated, VIRTUAL_CATALOG);
    expect(violations.join('\n')).toMatch(/setVirtualLinkOnlyMode/);
    expect(violations.some((item) => item.startsWith('createVirtualSession'))).toBe(false);
  });

  test('EspPage guards with the slug already read from params and no earlier data access', () => {
    const source = read(ESP_PAGE);
    const fn = exportedFunctionBodies(source).find((item) => item.name === 'EspPage');
    if (!fn) throw new Error('EspPage missing — cannot evaluate');
    const guardAt = fn.body.search(ESP_PAGE_GUARD);
    expect(guardAt).toBeGreaterThan(0);
    expect(fn.body.slice(0, guardAt)).not.toMatch(/\bprisma\b|\bfetch\s*\(/);
    const first = firstAwaitStatement(functionBody(fn.body));
    expect(first).toMatch(/await props\.params/);
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).toMatch(ESP_PAGE_GUARD);
  });

  test('dropping the guard from saveBeehiivFieldMappingsAction names that export', () => {
    const source = read(ESP_ACTIONS);
    expect(unguardedExports(source, ESP_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'saveBeehiivFieldMappingsAction', (body) =>
      body.replace(
        /const adminId = await requireEventPermission\("event:manage", \{ eventSlug \}\)\.catch\(\(\) => null\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, ESP_CATALOG);
    expect(violations.join('\n')).toMatch(/saveBeehiivFieldMappingsAction/);
    expect(violations.some((item) => item.startsWith('bulkSyncAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('saveBeehiivSignupRoutingAction'))).toBe(
      false,
    );
  });

  test('authorizeSegmentRead checks demo access before the event slug ref', () => {
    const source = read(SEGMENTS_ACTIONS);
    const start = source.indexOf('async function authorizeSegmentRead');
    if (start < 0) throw new Error('authorizeSegmentRead missing — cannot evaluate');
    const next = source.indexOf('\nasync function ', start + 1);
    if (next < 0) throw new Error('authorizeSegmentRead end missing — cannot evaluate');
    const body = source.slice(start, next);
    const demoAt = body.indexOf('await requireAdminOrDemoEvent(slug)');
    const returnAt = body.indexOf('if (access.readOnly) return;');
    const permAt = body.indexOf("requireEventPermission('event:manage', { eventSlug: slug })");
    expect(demoAt).toBeGreaterThanOrEqual(0);
    expect(returnAt).toBeGreaterThan(demoAt);
    expect(permAt).toBeGreaterThan(returnAt);
    expect(firstAwaitStatement(body)).toMatch(/await requireAdminOrDemoEvent\(slug\)/);
  });

  test('MediaRegistrationsPage guards with the slug already read from params', () => {
    const source = read(MEDIA_PAGE);
    const fn = exportedFunctionBodies(source).find((item) => item.name === 'MediaRegistrationsPage');
    if (!fn) throw new Error('MediaRegistrationsPage missing — cannot evaluate');
    const guard = /await requireEventPermission\(\s*'event:manage'\s*,\s*\{\s*eventSlug:\s*slug\s*\}\s*\)/;
    const guardAt = fn.body.search(guard);
    expect(guardAt).toBeGreaterThan(0);
    expect(fn.body.slice(0, guardAt)).not.toMatch(/\bprisma\b|\bfetch\s*\(/);
    const first = firstAwaitStatement(functionBody(fn.body));
    expect(first).toMatch(/await params/);
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).toMatch(guard);
  });

  test('dropping the guard from updateSessionPullQuote names that export', () => {
    const source = read(PULL_QUOTES_ACTIONS);
    expect(unguardedExports(source, PULL_QUOTES_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'updateSessionPullQuote', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: input\.eventSlug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, PULL_QUOTES_CATALOG);
    expect(violations.join('\n')).toMatch(/updateSessionPullQuote/);
    expect(violations.some((item) => item.startsWith('extractSessionPullQuotes'))).toBe(false);
    expect(violations.some((item) => item.startsWith('createManualPullQuote'))).toBe(false);
    const parsed = analyzeSource(PULL_QUOTES_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'updateSessionPullQuote',
    );
    expect(parsed.violations.some((violation) => violation.function === 'extractSessionPullQuotes')).toBe(
      false,
    );
    const assessed = assessFunction(PULL_QUOTES_ACTIONS, mutated, 'updateSessionPullQuote');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem).not.toBeNull();
  });

  test('dropping the guard from deleteVolunteerNeedAction names that export', () => {
    const source = read(VOLUNTEERS_ACTIONS);
    expect(unguardedExports(source, VOLUNTEERS_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'deleteVolunteerNeedAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, VOLUNTEERS_CATALOG);
    expect(violations.join('\n')).toMatch(/deleteVolunteerNeedAction/);
    expect(violations.some((item) => item.startsWith('createVolunteerNeedAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('updateVolunteerSignupStatusAction'))).toBe(
      false,
    );
    const parsed = analyzeSource(VOLUNTEERS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'deleteVolunteerNeedAction',
    );
  });

const INTEGRATIONS_EXPORTS = [
  'setEventIntegrationEnabledAction',
  'saveEventIntegrationConfigAction',
  'testMondayConnectionAction',
  'pushEventToCrmAction',
] as const;

function integrationsHelper(source: string): string {
  const start = source.indexOf('async function resolveEventForAdmin');
  if (start < 0) throw new Error('resolveEventForAdmin missing — cannot evaluate');
  const next = source.indexOf('\nfunction ', start + 1);
  if (next < 0) throw new Error('resolveEventForAdmin end missing — cannot evaluate');
  return source.slice(start, next);
}

  test('IntegrationsPage guards with the slug already read from params', () => {
    const source = read(INTEGRATIONS_PAGE);
    const fn = exportedFunctionBodies(source).find((item) => item.name === 'IntegrationsPage');
    if (!fn) throw new Error('IntegrationsPage missing — cannot evaluate');
    const guardAt = fn.body.search(DQ_EVENT_SLUG_PARAM);
    expect(guardAt).toBeGreaterThan(0);
    expect(fn.body.slice(0, guardAt)).not.toMatch(/\bprisma\b|\bfetch\s*\(/);
    const first = firstAwaitStatement(functionBody(fn.body));
    expect(first).toMatch(/await params/);
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).toMatch(DQ_EVENT_SLUG_PARAM);
  });

  test('resolveEventForAdmin guards with the event slug before any read', () => {
    const source = read(INTEGRATIONS_ACTIONS);
    const helper = integrationsHelper(source);
    const statement = firstAwaitStatement(helper);
    expect(statement).toMatch(DQ_EVENT_SLUG_BINDING);
    expect(helper.slice(0, helper.indexOf(statement))).not.toMatch(/\bprisma\b/);
    for (const name of INTEGRATIONS_EXPORTS) {
      const fn = exportedFunctionBodies(source).find((item) => item.name === name);
      if (!fn) throw new Error(`${name} missing — cannot evaluate`);
      const body = functionBody(fn.body);
      const first = firstAwaitStatement(body);
      // #388 hoist: the checker sees this permission before the helper.
      expect(first).toMatch(ESP_EVENT_SLUG_CATCH);
      expect(body.indexOf(first)).toBeLessThan(body.indexOf('resolveEventForAdmin'));
      expect(body).toMatch(/await resolveEventForAdmin\(eventSlug\)/);
      expect(BASELINE_KEYS.has(`${INTEGRATIONS_ACTIONS}\0${name}`)).toBe(false);
    }
    const parsed = analyzeSource(INTEGRATIONS_ACTIONS, source);
    expect(parsed.fatal).toEqual([]);
    for (const name of INTEGRATIONS_EXPORTS) {
      expect(parsed.violations.some((violation) => violation.function === name)).toBe(false);
    }
  });

  test('dropping the guard from resolveEventForAdmin names that helper', () => {
    const source = read(INTEGRATIONS_ACTIONS);
    const mutated = source.replace(
      /await requireEventPermission\("event:manage", \{ eventSlug \}\);\n/,
      '',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const statement = firstAwaitStatement(integrationsHelper(mutated));
    expect(statement).not.toMatch(/requireEventPermission/);
    expect(`resolveEventForAdmin: first await is ${statement.trim()}`).toMatch(
      /resolveEventForAdmin/,
    );
    expect(statement).toMatch(/prisma\.event\.findUnique/);
    const parsed = analyzeSource(INTEGRATIONS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    // The export hoist is a separate recognized guard, so the checker stays quiet.
    expect(parsed.violations.map((violation) => violation.function)).not.toContain(
      'saveEventIntegrationConfigAction',
    );
    const stripped = mutated.replace(
      /const adminId = await requireEventPermission\("event:manage", \{ eventSlug \}\)\.catch\(\(\) => null\);\n/g,
      '',
    );
    expect(stripped).not.toBe(mutated);
    assertParses(stripped);
    const parsedStripped = analyzeSource(INTEGRATIONS_ACTIONS, stripped);
    expect(parsedStripped.fatal).toEqual([]);
    expect(parsedStripped.violations.map((violation) => violation.function)).toEqual(
      expect.arrayContaining([...INTEGRATIONS_EXPORTS]),
    );
  });

  test('dropping the export guard from saveEventIntegrationConfigAction names that export', () => {
    const source = read(INTEGRATIONS_ACTIONS);
    const mutated = replaceExport(source, 'saveEventIntegrationConfigAction', (body) =>
      body.replace(
        /const adminId = await requireEventPermission\("event:manage", \{ eventSlug \}\)\.catch\(\(\) => null\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const fn = exportedFunctionBodies(mutated).find(
      (item) => item.name === 'saveEventIntegrationConfigAction',
    );
    if (!fn) throw new Error('saveEventIntegrationConfigAction missing — cannot evaluate');
    const statement = firstAwaitStatement(functionBody(fn.body));
    expect(statement).toMatch(/await resolveEventForAdmin\(eventSlug\)/);
    expect(statement).not.toMatch(/requireEventPermission/);
    const kept = exportedFunctionBodies(mutated).find(
      (item) => item.name === 'setEventIntegrationEnabledAction',
    );
    if (!kept) throw new Error('setEventIntegrationEnabledAction missing — cannot evaluate');
    const keptBody = functionBody(kept.body);
    expect(firstAwaitStatement(keptBody)).toMatch(ESP_EVENT_SLUG_CATCH);
    expect(keptBody).toMatch(/await resolveEventForAdmin\(eventSlug\)/);
    const parsed = analyzeSource(INTEGRATIONS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'saveEventIntegrationConfigAction',
    );
    expect(
      parsed.violations.some((violation) => violation.function === 'setEventIntegrationEnabledAction'),
    ).toBe(false);
  });

const RECAP_EXPORTS = [
  'generateSessionRecaps',
  'updateSessionRecap',
  'exportRecapsForBeehiiv',
] as const;

function recapHelper(source: string): string {
  const start = source.indexOf('async function loadOwnedEvent');
  if (start < 0) throw new Error('loadOwnedEvent missing — cannot evaluate');
  const next = source.indexOf('\nexport ', start + 1);
  if (next < 0) throw new Error('loadOwnedEvent end missing — cannot evaluate');
  return source.slice(start, next);
}

const CFP_EXPORTS = ['addCfpReviewer', 'removeCfpReviewer'] as const;

function cfpResolveEventForAdmin(source: string): string {
  const start = source.indexOf('async function resolveEventForAdmin');
  if (start < 0) throw new Error('cfp resolveEventForAdmin missing — cannot evaluate');
  const next = source.indexOf('\nasync function ', start + 1);
  if (next < 0) throw new Error('cfp resolveEventForAdmin end missing — cannot evaluate');
  return source.slice(start, next);
}

  test('cfp resolveEventForAdmin guards with the event id before any read', () => {
    const source = read(CFP_REVIEWER_ACTIONS);
    const helper = cfpResolveEventForAdmin(source);
    const statement = firstAwaitStatement(helper);
    expect(statement).toMatch(EVENT_ID_CATCH);
    expect(helper.slice(0, helper.indexOf(statement))).not.toMatch(/\bprisma\b/);
    for (const name of CFP_EXPORTS) {
      const fn = exportedFunctionBodies(source).find((item) => item.name === name);
      if (!fn) throw new Error(`${name} missing — cannot evaluate`);
      const body = functionBody(fn.body);
      const first = firstAwaitStatement(body);
      expect(first).toMatch(EVENT_ID_CATCH);
      expect(body.indexOf(first)).toBeLessThan(body.indexOf('resolveEventForAdmin'));
      expect(body).toMatch(/await resolveEventForAdmin\(slug, eventId\)/);
      expect(BASELINE_KEYS.has(`${CFP_REVIEWER_ACTIONS}\0${name}`)).toBe(false);
    }
    const parsed = analyzeSource(CFP_REVIEWER_ACTIONS, source);
    expect(parsed.fatal).toEqual([]);
    for (const name of CFP_EXPORTS) {
      expect(parsed.violations.some((violation) => violation.function === name)).toBe(false);
    }
  });

  test('dropping the guard from cfp resolveEventForAdmin names that helper', () => {
    const source = read(CFP_REVIEWER_ACTIONS);
    const mutated = source.replace(
      /const adminId = await requireEventPermission\('event:manage', \{ eventId \}\)\.catch\(\(\) => null\);\n/,
      '',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const statement = firstAwaitStatement(cfpResolveEventForAdmin(mutated));
    expect(statement).not.toMatch(/requireEventPermission/);
    expect(`resolveEventForAdmin: first await is ${statement.trim()}`).toMatch(
      /resolveEventForAdmin/,
    );
    expect(statement).toMatch(/prisma\.event\.findUnique/);
    const parsed = analyzeSource(CFP_REVIEWER_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).not.toContain(
      'removeCfpReviewer',
    );
    const stripped = mutated.replace(
      /const adminId = await requireEventPermission\('event:manage', \{ eventId \}\)\.catch\(\(\) => null\);\n/g,
      '',
    );
    expect(stripped).not.toBe(mutated);
    assertParses(stripped);
    const parsedStripped = analyzeSource(CFP_REVIEWER_ACTIONS, stripped);
    expect(parsedStripped.fatal).toEqual([]);
    expect(parsedStripped.violations.map((violation) => violation.function)).toEqual(
      expect.arrayContaining([...CFP_EXPORTS]),
    );
  });

  test('dropping the export guard from removeCfpReviewer names that export', () => {
    const source = read(CFP_REVIEWER_ACTIONS);
    const mutated = replaceExport(source, 'removeCfpReviewer', (body) =>
      body.replace(
        /const adminId = await requireEventPermission\('event:manage', \{ eventId \}\)\.catch\(\(\) => null\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const fn = exportedFunctionBodies(mutated).find((item) => item.name === 'removeCfpReviewer');
    if (!fn) throw new Error('removeCfpReviewer missing — cannot evaluate');
    const statement = firstAwaitStatement(functionBody(fn.body));
    expect(statement).toMatch(/await resolveEventForAdmin\(slug, eventId\)/);
    expect(statement).not.toMatch(/requireEventPermission/);
    const kept = exportedFunctionBodies(mutated).find((item) => item.name === 'addCfpReviewer');
    if (!kept) throw new Error('addCfpReviewer missing — cannot evaluate');
    const keptBody = functionBody(kept.body);
    expect(firstAwaitStatement(keptBody)).toMatch(EVENT_ID_CATCH);
    expect(keptBody).toMatch(/await resolveEventForAdmin\(slug, eventId\)/);
    const parsed = analyzeSource(CFP_REVIEWER_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain('removeCfpReviewer');
    expect(parsed.violations.some((violation) => violation.function === 'addCfpReviewer')).toBe(
      false,
    );
  });

  test('MediaPartnersPage guards with the slug already read from params', () => {
    const source = read(MEDIA_PARTNERS_PAGE);
    const fn = exportedFunctionBodies(source).find((item) => item.name === 'MediaPartnersPage');
    if (!fn) throw new Error('MediaPartnersPage missing — cannot evaluate');
    assertParses(source, ts.ScriptKind.TSX);
    const guardAt = fn.body.search(EVENT_SLUG_PARAM);
    expect(guardAt).toBeGreaterThan(0);
    expect(fn.body.slice(0, guardAt)).not.toMatch(
      /\bprisma\b|\bfetch\s*\(|await searchParams|ensureMediaPartnerTiers\s*\(/,
    );
    const first = firstAwaitStatement(functionBody(fn.body));
    expect(first).toMatch(/await params/);
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).toMatch(EVENT_SLUG_PARAM);
  });

  test('dropping the guard from MediaPartnersPage names that page', () => {
    const source = read(MEDIA_PARTNERS_PAGE);
    const mutated = source.replace(
      /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
      '',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated, ts.ScriptKind.TSX);
    const fn = exportedFunctionBodies(mutated).find((item) => item.name === 'MediaPartnersPage');
    if (!fn) throw new Error('MediaPartnersPage missing — cannot evaluate');
    const first = firstAwaitStatement(functionBody(fn.body));
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).not.toMatch(EVENT_SLUG_PARAM);
    expect(`MediaPartnersPage: second await is ${second.trim()}`).toMatch(/MediaPartnersPage/);
    expect(second).toMatch(/await searchParams/);
  });

  test('dropping the guard from resolvePeerMessageReportAction names that export', () => {
    const source = read(MODERATION_ACTIONS);
    expect(unguardedExports(source, MODERATION_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'resolvePeerMessageReportAction', (body) =>
      body.replace(
        /const clerkUserId = await requireEventPermission\('event:manage', \{ eventSlug: input\.eventSlug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, MODERATION_CATALOG);
    expect(violations.join('\n')).toMatch(/resolvePeerMessageReportAction/);
    const parsed = analyzeSource(MODERATION_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'resolvePeerMessageReportAction',
    );
  });

  test('loadOwnedEvent guards with the event slug before any read', () => {
    const source = read(RECAP_ACTIONS);
    const helper = recapHelper(source);
    const statement = firstAwaitStatement(helper);
    expect(statement).toMatch(EVENT_SLUG_BINDING);
    expect(helper.slice(0, helper.indexOf(statement))).not.toMatch(/\bprisma\b/);
    for (const name of RECAP_EXPORTS) {
      const fn = exportedFunctionBodies(source).find((item) => item.name === name);
      if (!fn) throw new Error(`${name} missing — cannot evaluate`);
      const body = functionBody(fn.body);
      const first = firstAwaitStatement(body);
      expect(first).toMatch(EVENT_SLUG_BINDING);
      expect(body.indexOf(first)).toBeLessThan(body.indexOf('loadOwnedEvent'));
      expect(body).toMatch(/await loadOwnedEvent\(eventSlug\)/);
      expect(BASELINE_KEYS.has(`${RECAP_ACTIONS}\0${name}`)).toBe(false);
    }
    const parsed = analyzeSource(RECAP_ACTIONS, source);
    expect(parsed.fatal).toEqual([]);
    for (const name of RECAP_EXPORTS) {
      expect(parsed.violations.some((violation) => violation.function === name)).toBe(false);
    }
  });

  test('dropping the guard from loadOwnedEvent names that helper', () => {
    const source = read(RECAP_ACTIONS);
    const mutated = source.replace(
      /await requireEventPermission\('event:manage', \{ eventSlug \}\);\n/,
      '',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const statement = firstAwaitStatement(recapHelper(mutated));
    expect(statement).not.toMatch(/requireEventPermission/);
    expect(`loadOwnedEvent: first await is ${statement.trim()}`).toMatch(/loadOwnedEvent/);
    expect(statement).toMatch(/prisma\.event\.findUnique/);
    const parsed = analyzeSource(RECAP_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).not.toContain(
      'updateSessionRecap',
    );
    const stripped = mutated.replace(
      /await requireEventPermission\('event:manage', \{ eventSlug \}\);\n/g,
      '',
    );
    expect(stripped).not.toBe(mutated);
    assertParses(stripped);
    const parsedStripped = analyzeSource(RECAP_ACTIONS, stripped);
    expect(parsedStripped.fatal).toEqual([]);
    expect(parsedStripped.violations.map((violation) => violation.function)).toEqual(
      expect.arrayContaining([...RECAP_EXPORTS]),
    );
  });

  test('dropping the export guard from updateSessionRecap names that export', () => {
    const source = read(RECAP_ACTIONS);
    const mutated = replaceExport(source, 'updateSessionRecap', (body) =>
      body.replace(/await requireEventPermission\('event:manage', \{ eventSlug \}\);\n/, ''),
    );
    assertParses(mutated);
    const fn = exportedFunctionBodies(mutated).find((item) => item.name === 'updateSessionRecap');
    if (!fn) throw new Error('updateSessionRecap missing — cannot evaluate');
    const statement = firstAwaitStatement(functionBody(fn.body));
    expect(statement).toMatch(/await loadOwnedEvent\(eventSlug\)/);
    expect(statement).not.toMatch(/requireEventPermission/);
    const kept = exportedFunctionBodies(mutated).find(
      (item) => item.name === 'generateSessionRecaps',
    );
    if (!kept) throw new Error('generateSessionRecaps missing — cannot evaluate');
    const keptBody = functionBody(kept.body);
    expect(firstAwaitStatement(keptBody)).toMatch(EVENT_SLUG_BINDING);
    expect(keptBody).toMatch(/await loadOwnedEvent\(eventSlug\)/);
    const parsed = analyzeSource(RECAP_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'updateSessionRecap',
    );
    expect(
      parsed.violations.some((violation) => violation.function === 'generateSessionRecaps'),
    ).toBe(false);
  });

  test('dropping the guard from setRevenueTargetAction names that export', () => {
    const source = read(REVENUE_ACTIONS);
    expect(unguardedExports(source, REVENUE_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'setRevenueTargetAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventId \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, REVENUE_CATALOG);
    expect(violations.join('\n')).toMatch(/setRevenueTargetAction/);
    const parsed = analyzeSource(REVENUE_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'setRevenueTargetAction',
    );
  });

  test('OrganizerEventSearchPage guards with the slug already read from params', () => {
    const source = read(SEARCH_PAGE);
    const fn = exportedFunctionBodies(source).find(
      (item) => item.name === 'OrganizerEventSearchPage',
    );
    if (!fn) throw new Error('OrganizerEventSearchPage missing — cannot evaluate');
    assertParses(source, ts.ScriptKind.TSX);
    const guardAt = fn.body.search(EVENT_SLUG_PARAM);
    expect(guardAt).toBeGreaterThan(0);
    expect(fn.body.slice(0, guardAt)).not.toMatch(
      /\bprisma\b|\bfetch\s*\(|await searchParams|searchOrganizerContent\s*\(/,
    );
    const first = firstAwaitStatement(functionBody(fn.body));
    expect(first).toMatch(/await params/);
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).toMatch(EVENT_SLUG_PARAM);
  });

  test('dropping the guard from OrganizerEventSearchPage names that page', () => {
    const source = read(SEARCH_PAGE);
    const mutated = source.replace(
      /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
      '',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated, ts.ScriptKind.TSX);
    const fn = exportedFunctionBodies(mutated).find(
      (item) => item.name === 'OrganizerEventSearchPage',
    );
    if (!fn) throw new Error('OrganizerEventSearchPage missing — cannot evaluate');
    const first = firstAwaitStatement(functionBody(fn.body));
    const second = firstAwaitStatement(fn.body.slice(fn.body.indexOf(first) + first.length));
    expect(second).not.toMatch(EVENT_SLUG_PARAM);
    expect(`OrganizerEventSearchPage: second await is ${second.trim()}`).toMatch(
      /OrganizerEventSearchPage/,
    );
    expect(second).toMatch(/await searchParams/);
  });

  test('dropping the guard from getAnalyticsData names that export', () => {
    const source = read(ANALYTICS_ACTIONS);
    expect(unguardedExports(source, ANALYTICS_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'getAnalyticsData', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventId \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, ANALYTICS_CATALOG);
    expect(violations.join('\n')).toMatch(/getAnalyticsData/);
    expect(violations.some((item) => item.startsWith('getAnalyticsPnlSummary'))).toBe(false);
    const parsed = analyzeSource(ANALYTICS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain('getAnalyticsData');
  });

  test('dropping the guard from revokeBoothStaffTokenAction names that export', () => {
    const source = read(LEAD_CAPTURE_ACTIONS);
    expect(unguardedExports(source, LEAD_CAPTURE_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'revokeBoothStaffTokenAction', (body) =>
      body.replace(
        /await requireEventPermission\("event:manage", \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, LEAD_CAPTURE_CATALOG);
    expect(violations.join('\n')).toMatch(/revokeBoothStaffTokenAction/);
    expect(violations.some((item) => item.startsWith('issueBoothStaffTokenAction'))).toBe(false);
    const parsed = analyzeSource(LEAD_CAPTURE_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'revokeBoothStaffTokenAction',
    );
  });

  test('dropping the guard from sendReportAction names that export', () => {
    const source = read(REPORTS_ACTIONS);
    expect(unguardedExports(source, REPORTS_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'sendReportAction', (body) =>
      body.replace(
        /const adminId = await requireEventPermission\("event:manage", \{ eventSlug \}\)\.catch\(\(\) => null\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, REPORTS_CATALOG);
    expect(violations.join('\n')).toMatch(/sendReportAction/);
    expect(violations.some((item) => item.startsWith('generateReportAction'))).toBe(false);
    const parsed = analyzeSource(REPORTS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain('sendReportAction');
  });

  test('dropping the guard from updateOffsiteEventAction names that export', () => {
    const source = read(OFFSITE_ACTIONS);
    expect(unguardedExports(source, OFFSITE_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'updateOffsiteEventAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, OFFSITE_CATALOG);
    expect(violations.join('\n')).toMatch(/updateOffsiteEventAction/);
    expect(violations.some((item) => item.startsWith('createOffsiteEventAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('deleteOffsiteEventAction'))).toBe(false);
    const parsed = analyzeSource(OFFSITE_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'updateOffsiteEventAction',
    );
  });

  test('dropping the guard from toggleEventReviewHighlight names that export', () => {
    const source = read(REVIEWS_ACTIONS);
    expect(unguardedExports(source, REVIEWS_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'toggleEventReviewHighlight', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, REVIEWS_CATALOG);
    expect(violations.join('\n')).toMatch(/toggleEventReviewHighlight/);
    expect(violations.some((item) => item.startsWith('setEventReviewStatus'))).toBe(false);
    expect(violations.some((item) => item.startsWith('deleteEventReview'))).toBe(false);
    const parsed = analyzeSource(REVIEWS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'toggleEventReviewHighlight',
    );
  });

  test('dropping the guard from updateVendorAction names that export', () => {
    const source = read(VENDORS_ACTIONS);
    expect(unguardedExports(source, VENDORS_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'updateVendorAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, VENDORS_CATALOG);
    expect(violations.join('\n')).toMatch(/updateVendorAction/);
    expect(violations.some((item) => item.startsWith('createVendorAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('deleteVendorAction'))).toBe(false);
    const parsed = analyzeSource(VENDORS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain('updateVendorAction');
  });

  test('team member actions guard with the event id already in scope', () => {
    const source = read(PROJECTS_ACTIONS);
    for (const name of ['addTeamMemberAction', 'removeTeamMemberAction'] as const) {
      const fn = exportedFunctionBodies(source).find((item) => item.name === name);
      if (!fn) throw new Error(`${name} missing — cannot evaluate`);
      expect(firstAwaitStatement(functionBody(fn.body))).toMatch(EVENT_ID_BINDING);
    }
    const result = analyzeSource(PROJECTS_ACTIONS, source);
    expect(result.fatal).toEqual([]);
    for (const name of ['addTeamMemberAction', 'removeTeamMemberAction']) {
      expect(result.violations.some((violation) => violation.function === name)).toBe(false);
    }
  });

  test('dropping the guard from removeTeamMemberAction names that export', () => {
    const source = read(PROJECTS_ACTIONS);
    const mutated = replaceExport(source, 'removeTeamMemberAction', (body) =>
      body.replace(
        /const adminId = await requireEventPermission\('event:manage', \{ eventId \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const parsed = analyzeSource(PROJECTS_ACTIONS, mutated);
    expect(parsed.fatal).toEqual([]);
    expect(parsed.violations.map((violation) => violation.function)).toContain(
      'removeTeamMemberAction',
    );
    expect(parsed.violations.some((violation) => violation.function === 'addTeamMemberAction')).toBe(
      false,
    );
    const assessed = assessFunction(PROJECTS_ACTIONS, mutated, 'removeTeamMemberAction');
    expect(assessed.fatal).toEqual([]);
    expect(assessed.problem).not.toBeNull();
  });

  test('dropping the guard from previewBroadcastAudience names that export', () => {
    const source = read(MESSAGING_ACTIONS);
    expect(unguardedExports(source, MESSAGING_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'previewBroadcastAudience', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventId: input\.eventId \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, MESSAGING_CATALOG);
    expect(violations.join('\n')).toMatch(/previewBroadcastAudience/);
    expect(violations.some((item) => item.startsWith('sendBroadcast'))).toBe(false);
    expect(violations.some((item) => item.startsWith('searchMessagingAttendees'))).toBe(false);
  });

  test('dropping the guard from setMediaResourceFilePublished names that export', () => {
    const source = read(MEDIA_KIT);
    expect(unguardedExports(source, MEDIA_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'setMediaResourceFilePublished', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, MEDIA_CATALOG);
    expect(violations.join('\n')).toMatch(/setMediaResourceFilePublished/);
    expect(violations.some((item) => item.startsWith('updatePressKitBoilerplate'))).toBe(false);
    expect(violations.some((item) => item.startsWith('deleteMediaResourceFile'))).toBe(false);
  });

  test('dropping the guard from updateSegmentAction names that export', () => {
    const source = read(SEGMENTS_ACTIONS);
    expect(unguardedExports(source, SEGMENTS_CATALOG)).toEqual([]);
    const mutated = replaceExport(source, 'updateSegmentAction', (body) =>
      body.replace(
        /await requireEventPermission\('event:manage', \{ eventSlug: slug \}\);\n/,
        '',
      ),
    );
    assertParses(mutated);
    const violations = unguardedExports(mutated, SEGMENTS_CATALOG);
    expect(violations.join('\n')).toMatch(/updateSegmentAction/);
    expect(violations.some((item) => item.startsWith('createSegmentAction'))).toBe(false);
    expect(violations.some((item) => item.startsWith('deleteSegmentAction'))).toBe(false);
  });

  test('dropping catch-to-null from bulkSyncAction names that export', () => {
    const source = read(ESP_ACTIONS);
    const mutated = replaceExport(source, 'bulkSyncAction', (body) =>
      body.replace(/\.catch\(\(\) => null\)/, ''),
    );
    assertParses(mutated);
    expect(mutated).toMatch(/await requireEventPermission\("event:manage", \{ eventSlug \}\)/);
    const violations = unguardedExports(mutated, ESP_CATALOG);
    expect(violations.join('\n')).toMatch(/bulkSyncAction/);
    expect(violations.some((item) => item.startsWith('testBeehiivConnectionAction'))).toBe(false);
  });

  test('stripping the public marker names getWebinarCsvTargetFieldOptions', () => {
    const source = read(VIRTUAL_CSV);
    expect(unguardedExports(source, VIRTUAL_CATALOG)).toEqual([]);
    const mutated = source.replace(
      /^\/\/ server-action-guard: public[^\n]*\n/m,
      '',
    );
    expect(mutated).not.toBe(source);
    assertParses(mutated);
    const violations = unguardedExports(mutated, VIRTUAL_CATALOG);
    expect(violations.join('\n')).toMatch(/getWebinarCsvTargetFieldOptions/);
    expect(violations.some((item) => item.startsWith('previewWebinarRegistrantCsvAction'))).toBe(
      false,
    );
  });
});

describe('virtual actions deny and allow refs (#370)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbCalls.length = 0;
    mocks.requireAdmin.mockResolvedValue('admin-1');
  });

  test.each(VIRTUAL_CALLS)(
    '$name denies through the new helper and does not read or write',
    async (entry) => {
      mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
      await Promise.resolve(entry.call()).catch(() => undefined);
      entry.assertRef();
      expect(mocks.dbCalls).toEqual([]);
    },
  );

  test.each(VIRTUAL_CALLS)('$name allows only after the new helper ref', async (entry) => {
    await Promise.resolve(entry.call()).catch(() => undefined);
    entry.assertRef();
  });
});
