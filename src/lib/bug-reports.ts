/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * In-app bug reporter + triage (#291 / core of #292).
 *
 * Pure helpers for page-context capture, export shaping, and optional
 * GitHub issue mirroring. Schema lives on main (BugReport) — no migrations.
 *
 * Shared by:
 * - Signed-in / demo-session BugReporter (#291)
 * - Signed-out public route POST /api/public/bug-reports (#2341)
 * - Report-a-problem widget + error boundary (#46a)
 * - QA walkthrough panel (#1059) — marks pageContext.qaWalkthrough
 */

import {
  DEFAULT_FREE_TEXT_MAX,
  DEFAULT_SHORT_TEXT_MAX,
  InputSecurityError,
  assertSafeFreeText,
  normalizeEmail,
  normalizeUrl,
} from '@/lib/input-security';
import { assertClean } from '@/lib/moderation';

/**
 * `submitBugReportAction` sets this when the caller is neither signed in
 * nor in a server-validated demo session. The client demo cookie is not
 * this signal. The widget retries the public route once on this reason only.
 */
export const BUG_REPORT_UNAUTHORIZED_REASON = 'unauthorized' as const;

// ── Status ──────────────────────────────────────────────────

export const BUG_REPORT_STATUSES = ['OPEN', 'TRIAGED', 'CLOSED'] as const;
export type BugReportStatus = (typeof BUG_REPORT_STATUSES)[number];

export function isBugReportStatus(value: unknown): value is BugReportStatus {
  return (
    typeof value === 'string' &&
    (BUG_REPORT_STATUSES as readonly string[]).includes(value)
  );
}

// ── Type (bug vs general feedback / feature request) ────────

export const BUG_REPORT_TYPES = ['BUG', 'FEEDBACK'] as const;
export type BugReportType = (typeof BUG_REPORT_TYPES)[number];

export function isBugReportType(value: unknown): value is BugReportType {
  return (
    typeof value === 'string' &&
    (BUG_REPORT_TYPES as readonly string[]).includes(value)
  );
}

/** Client/admin filter tokens; ALL is not stored on the row. */
export const BUG_REPORT_TYPE_FILTERS = ['ALL', ...BUG_REPORT_TYPES] as const;
export type BugReportTypeFilter = (typeof BUG_REPORT_TYPE_FILTERS)[number];

export function isBugReportTypeFilter(
  value: unknown
): value is BugReportTypeFilter {
  return (
    typeof value === 'string' &&
    (BUG_REPORT_TYPE_FILTERS as readonly string[]).includes(value)
  );
}

// ── Severity (bugs only; null for feedback) ─────────────────

export const BUG_REPORT_SEVERITIES = [
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
] as const;
export type BugReportSeverity = (typeof BUG_REPORT_SEVERITIES)[number];

export function isBugReportSeverity(
  value: unknown
): value is BugReportSeverity {
  return (
    typeof value === 'string' &&
    (BUG_REPORT_SEVERITIES as readonly string[]).includes(value)
  );
}

// ── Source classification (QA / error boundary / general) ────

export const BUG_REPORT_SOURCES = ['ALL', 'QA', 'ERROR', 'GENERAL'] as const;
export type BugReportSourceFilter = (typeof BUG_REPORT_SOURCES)[number];
export type BugReportSource = Exclude<BugReportSourceFilter, 'ALL'>;

export function isBugReportSourceFilter(
  value: unknown
): value is BugReportSourceFilter {
  return (
    typeof value === 'string' &&
    (BUG_REPORT_SOURCES as readonly string[]).includes(value)
  );
}

/**
 * Sanitize a client-supplied metadata token before storage / GitHub mirror.
 * Strips control, zero-width, and bidi characters and constrains to a safe
 * character class so the value cannot break Markdown formatting.
 */
function sanitizeContextToken(raw: string, maxLen: number): string | undefined {
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim();
  if (!cleaned) return undefined;
  // Allow alphanumerics, separators common in keys/codes, and limited punctuation.
  const safe = cleaned.replace(/[^A-Za-z0-9_.:\-/@]/g, '').slice(0, maxLen);
  return safe || undefined;
}

const PAGE_LOCATION_MAX = 2_048;

function stripHttpLocation(value: string): string {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/**
 * Drop the query and fragment from a bug-report page location.
 * `store` still checks absolute HTTP(S) values with normalizeUrl, so
 * credentials and non-public hosts fail closed. `present` is for capture,
 * export, and the GitHub mirror: it never throws and never returns the raw
 * value. This does not scan free text or path segments, and it does not
 * rewrite rows already stored in the database.
 */
export function sanitizeBugReportPageLocation(
  value: unknown,
  mode: 'store' | 'present' = 'present',
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, PAGE_LOCATION_MAX);
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    if (mode === 'store') {
      const validated = normalizeUrl(trimmed, { label: 'Page URL' });
      if (!validated) return null;
      return stripHttpLocation(validated);
    }
    try {
      return stripHttpLocation(trimmed);
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return (trimmed.split(/[?#]/, 1)[0] || '/').slice(0, PAGE_LOCATION_MAX);
  }

  return null;
}

function presentPageLocation(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  return sanitizeBugReportPageLocation(value, 'present');
}

function presentPageContextValue(value: unknown): unknown {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  if (typeof out.pageUrl === 'string') {
    const pageUrl = presentPageLocation(out.pageUrl);
    if (pageUrl) out.pageUrl = pageUrl;
    else delete out.pageUrl;
  }
  if (typeof out.pathname === 'string') {
    const pathname = presentPageLocation(out.pathname);
    if (pathname) out.pathname = pathname;
    else delete out.pathname;
  }
  return out;
}

// ── Page context ────────────────────────────────────────────

export type BugReportPageContext = {
  pathname?: string;
  pageUrl?: string;
  viewport?: { width: number; height: number };
  userAgent?: string;
  capturedAt?: string;
  /** Set by QA walkthrough panel (#1059). */
  qaWalkthrough?: boolean;
  /** Registry key from src/lib/qa/page-tree.ts when submitted from QA mode. */
  qaPageKey?: string;
  /** Error registry code when reported from AppErrorBoundary (#46a). */
  errorCode?: string;
  /** Logical source label (e.g. error-boundary, root). */
  source?: string;
  [key: string]: unknown;
};

export function capturePageContextClient(): BugReportPageContext {
  if (typeof window === 'undefined') {
    return { capturedAt: new Date().toISOString() };
  }
  const pathname = sanitizeBugReportPageLocation(
    window.location.pathname,
    'present',
  );
  const pageUrl = sanitizeBugReportPageLocation(window.location.href, 'present');
  return {
    ...(pathname ? { pathname } : {}),
    ...(pageUrl ? { pageUrl } : {}),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
    },
    userAgent:
      typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    capturedAt: new Date().toISOString(),
  };
}

/** True when pageContext was produced by the QA walkthrough panel. */
export function isQaWalkthroughContext(ctx: unknown): boolean {
  if (ctx == null || typeof ctx !== 'object' || Array.isArray(ctx)) return false;
  const c = ctx as BugReportPageContext;
  if (c.qaWalkthrough === true) return true;
  if (typeof c.qaPageKey === 'string' && c.qaPageKey.trim()) return true;
  return false;
}

/**
 * Classify a stored BugReport for triage filters.
 * Prefers structured pageContext; falls back to description markers from
 * the anonymous report-problem route (which folds code/source into text).
 */
export function classifyBugReportSource(report: {
  pageContext?: unknown;
  title?: string | null;
  description?: string | null;
}): BugReportSource {
  if (isQaWalkthroughContext(report.pageContext)) return 'QA';

  const ctx =
    report.pageContext &&
    typeof report.pageContext === 'object' &&
    !Array.isArray(report.pageContext)
      ? (report.pageContext as BugReportPageContext)
      : null;

  if (ctx?.source === 'error-boundary' || ctx?.errorCode) return 'ERROR';

  const desc = report.description ?? '';
  // Anchor to the leading [code: … · source: error-boundary] prefix that the
  // anonymous report-problem route emits, not free-text quotes of error codes.
  if (/^\[[^\]]*\bcode:\s*ERR_[^\]]*\]/i.test(desc.trim())) {
    return 'ERROR';
  }

  const title = report.title ?? '';
  if (/^QA feedback:/i.test(title)) return 'QA';

  return 'GENERAL';
}

/** Normalize/clamp a client-supplied pageContext blob for storage. */
export function normalizePageContext(
  raw: unknown
): BugReportPageContext | null {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;

  const src = raw as Record<string, unknown>;
  const out: BugReportPageContext = {};

  if (typeof src.pathname === 'string') {
    const pathname = sanitizeBugReportPageLocation(src.pathname, 'store');
    if (pathname) out.pathname = pathname;
  }
  if (typeof src.pageUrl === 'string') {
    const pageUrl = sanitizeBugReportPageLocation(src.pageUrl, 'store');
    if (pageUrl) out.pageUrl = pageUrl;
  }
  if (typeof src.userAgent === 'string') {
    out.userAgent = src.userAgent.slice(0, 1_024);
  }
  if (typeof src.capturedAt === 'string') {
    out.capturedAt = src.capturedAt.slice(0, 64);
  }

  if (src.viewport && typeof src.viewport === 'object' && !Array.isArray(src.viewport)) {
    const v = src.viewport as Record<string, unknown>;
    const width = typeof v.width === 'number' && Number.isFinite(v.width) ? Math.round(v.width) : undefined;
    const height =
      typeof v.height === 'number' && Number.isFinite(v.height)
        ? Math.round(v.height)
        : undefined;
    if (width != null && height != null) {
      out.viewport = {
        width: Math.max(0, Math.min(width, 100_000)),
        height: Math.max(0, Math.min(height, 100_000)),
      };
    }
  }

  // QA walkthrough (#1059) — must survive storage so triage can filter.
  if (src.qaWalkthrough === true) {
    out.qaWalkthrough = true;
  }
  if (typeof src.qaPageKey === 'string' && src.qaPageKey.trim()) {
    const key = sanitizeContextToken(src.qaPageKey, 128);
    if (key) out.qaPageKey = key;
  }

  // Error-boundary / report-problem structured metadata (#46a).
  if (typeof src.errorCode === 'string' && src.errorCode.trim()) {
    const code = sanitizeContextToken(src.errorCode, 64);
    if (code) out.errorCode = code;
  }
  if (typeof src.source === 'string' && src.source.trim()) {
    const source = sanitizeContextToken(src.source, 128);
    if (source) out.source = source;
  }

  return Object.keys(out).length > 0 ? out : null;
}

// ── Create input ────────────────────────────────────────────

export type CreateBugReportInput = {
  title: string;
  description: string;
  pageUrl?: string | null;
  pageContext?: unknown;
  screenshotUrl?: string | null;
  reporterName?: string | null;
  reporterEmail?: string | null;
  reporterClerkId?: string | null;
  eventId?: string | null;
  /** BUG | FEEDBACK — defaults to BUG when omitted (backward compatible). */
  type?: string | null;
  /** LOW | MEDIUM | HIGH | CRITICAL — optional; bugs only, null for feedback. */
  severity?: string | null;
};

export type NormalizedBugReportCreate = {
  title: string;
  description: string;
  pageUrl: string | null;
  pageContext: BugReportPageContext | null;
  screenshotUrl: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  reporterClerkId: string | null;
  eventId: string | null;
  status: 'OPEN';
  type: BugReportType;
  severity: BugReportSeverity | null;
};

const TITLE_MAX = 200;
const NAME_MAX = 120;

/**
 * Validate + normalize a bug report submission. Throws InputSecurityError /
 * HttpUrlValidationError-style messages as InputSecurityError for callers.
 */
export function normalizeCreateBugReportInput(
  input: CreateBugReportInput
): NormalizedBugReportCreate {
  // Bug reports are stored, not fed to AI — skip injection heuristic.
  // Still run the public UGC moderation gate (title/description may mirror
  // to GitHub and are visible to organizers / triage surfaces).
  const title = assertSafeFreeText(input.title, {
    maxLength: TITLE_MAX,
    label: 'Title',
    allowEmpty: false,
    checkInjection: false,
  });
  assertClean(title, { label: 'Title', allowEmpty: false });

  const description = assertSafeFreeText(input.description, {
    maxLength: DEFAULT_FREE_TEXT_MAX,
    label: 'Description',
    allowEmpty: false,
    checkInjection: false,
  });
  assertClean(description, { label: 'Description', allowEmpty: false });

  let pageUrl: string | null = null;
  if (input.pageUrl != null && String(input.pageUrl).trim() !== '') {
    // Page URL is auto-captured from the client; accept http(s) or a
    // same-origin path. Query and fragment are removed. Anything else is
    // dropped rather than stored raw.
    pageUrl = sanitizeBugReportPageLocation(String(input.pageUrl), 'store');
  }

  let screenshotUrl: string | null = null;
  if (input.screenshotUrl != null && String(input.screenshotUrl).trim() !== '') {
    screenshotUrl = normalizeUrl(input.screenshotUrl, {
      label: 'Screenshot URL',
      kind: 'image',
    });
  }

  let reporterName: string | null = null;
  if (input.reporterName != null && String(input.reporterName).trim() !== '') {
    const name = assertSafeFreeText(input.reporterName, {
      maxLength: NAME_MAX,
      label: 'Name',
      allowEmpty: true,
      checkInjection: false,
    });
    reporterName = name || null;
  }

  let reporterEmail: string | null = null;
  if (input.reporterEmail != null && String(input.reporterEmail).trim() !== '') {
    reporterEmail = normalizeEmail(String(input.reporterEmail));
  }

  let reporterClerkId: string | null = null;
  if (
    typeof input.reporterClerkId === 'string' &&
    input.reporterClerkId.trim()
  ) {
    reporterClerkId = input.reporterClerkId.trim().slice(0, 128);
  }

  let eventId: string | null = null;
  if (typeof input.eventId === 'string' && input.eventId.trim()) {
    eventId = input.eventId.trim().slice(0, 64);
  }

  // Default BUG when omitted so existing callers stay valid (#291 → #292).
  // Codex review: reject non-string input outright rather than coercing via
  // String() — String(["FEEDBACK"]) === "FEEDBACK", which would otherwise
  // let an array/object slip past validation as if it were a plain string.
  let type: BugReportType = 'BUG';
  if (input.type != null) {
    if (typeof input.type !== 'string') {
      throw new InputSecurityError(
        'Type must be BUG or FEEDBACK.',
        'invalid-format'
      );
    }
    if (input.type.trim() !== '') {
      const rawType = input.type.trim().toUpperCase();
      if (!isBugReportType(rawType)) {
        throw new InputSecurityError(
          'Type must be BUG or FEEDBACK.',
          'invalid-format'
        );
      }
      type = rawType;
    }
  }

  let severity: BugReportSeverity | null = null;
  if (input.severity != null) {
    if (typeof input.severity !== 'string') {
      throw new InputSecurityError(
        'Severity must be LOW, MEDIUM, HIGH, or CRITICAL.',
        'invalid-format'
      );
    }
    if (input.severity.trim() !== '') {
      const rawSeverity = input.severity.trim().toUpperCase();
      if (!isBugReportSeverity(rawSeverity)) {
        throw new InputSecurityError(
          'Severity must be LOW, MEDIUM, HIGH, or CRITICAL.',
          'invalid-format'
        );
      }
      severity = rawSeverity;
    }
  }
  // Severity applies to bug reports only; feedback always stores null.
  if (type === 'FEEDBACK') {
    severity = null;
  }

  const pageContext = normalizePageContext(input.pageContext);

  return {
    title,
    description,
    pageUrl,
    pageContext,
    screenshotUrl,
    reporterName,
    reporterEmail,
    reporterClerkId,
    eventId,
    status: 'OPEN',
    type,
    severity,
  };
}

// ── Export shaping ──────────────────────────────────────────

export type BugReportExportRow = {
  id: string;
  status: string;
  type: string;
  severity: string | null;
  title: string;
  description: string;
  pageUrl: string | null;
  pageContext: string;
  screenshotUrl: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  reporterClerkId: string | null;
  eventId: string | null;
  githubIssueUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BugReportLike = {
  id: string;
  status: string;
  type?: string | null;
  severity?: string | null;
  title: string;
  description: string;
  pageUrl: string | null;
  pageContext: unknown;
  screenshotUrl: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  reporterClerkId: string | null;
  eventId: string | null;
  githubIssueUrl: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

function iso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function pageContextToString(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/** Shape DB rows into stable export records (CSV/JSON). */
export function shapeBugReportsForExport(
  rows: BugReportLike[]
): BugReportExportRow[] {
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    type: row.type ?? 'BUG',
    severity: row.severity ?? null,
    title: row.title,
    description: row.description,
    pageUrl: presentPageLocation(row.pageUrl),
    pageContext: pageContextToString(presentPageContextValue(row.pageContext)),
    screenshotUrl: row.screenshotUrl ?? null,
    reporterName: row.reporterName ?? null,
    reporterEmail: row.reporterEmail ?? null,
    reporterClerkId: row.reporterClerkId ?? null,
    eventId: row.eventId ?? null,
    githubIssueUrl: row.githubIssueUrl ?? null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }));
}

const CSV_COLUMNS: Array<{ key: keyof BugReportExportRow; label: string }> = [
  { key: 'id', label: 'id' },
  { key: 'status', label: 'status' },
  { key: 'type', label: 'type' },
  { key: 'severity', label: 'severity' },
  { key: 'title', label: 'title' },
  { key: 'description', label: 'description' },
  { key: 'pageUrl', label: 'pageUrl' },
  { key: 'pageContext', label: 'pageContext' },
  { key: 'screenshotUrl', label: 'screenshotUrl' },
  { key: 'reporterName', label: 'reporterName' },
  { key: 'reporterEmail', label: 'reporterEmail' },
  { key: 'reporterClerkId', label: 'reporterClerkId' },
  { key: 'eventId', label: 'eventId' },
  { key: 'githubIssueUrl', label: 'githubIssueUrl' },
  { key: 'createdAt', label: 'createdAt' },
  { key: 'updatedAt', label: 'updatedAt' },
];

function escapeCsvField(value: string | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const s = /^[\t\r ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function bugReportsToCsv(rows: BugReportLike[]): string {
  const shaped = shapeBugReportsForExport(rows);
  const header = CSV_COLUMNS.map((c) => escapeCsvField(c.label)).join(',');
  const body = shaped.map((row) =>
    CSV_COLUMNS.map((c) => escapeCsvField(row[c.key])).join(',')
  );
  return `\uFEFF${[header, ...body].join('\r\n')}`;
}

export function bugReportsToJson(rows: BugReportLike[]): string {
  return JSON.stringify(shapeBugReportsForExport(rows), null, 2);
}

// ── GitHub mirror (optional, graceful) ──────────────────────

/**
 * Env:
 *   GITHUB_BUGREPORT_TOKEN — fine-grained or classic PAT with issues:write
 *   GITHUB_BUGREPORT_REPO  — owner/name (e.g. The-AIE/conference-os)
 *
 * When either is missing/placeholder, GitHub actions are disabled.
 */
export function isGitHubBugReportConfigured(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): boolean {
  const token = env.GITHUB_BUGREPORT_TOKEN?.trim();
  const repo = env.GITHUB_BUGREPORT_REPO?.trim();
  if (!token || !repo) return false;
  if (token.includes('placeholder') || repo.includes('placeholder')) return false;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return false;
  return true;
}

function getGitHubBugReportConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): { token: string; owner: string; repo: string } | null {
  if (!isGitHubBugReportConfigured(env)) return null;
  const token = env.GITHUB_BUGREPORT_TOKEN!.trim();
  const full = env.GITHUB_BUGREPORT_REPO!.trim();
  const [owner, repo] = full.split('/');
  if (!owner || !repo) return null;
  return { token, owner, repo };
}

export function buildGitHubIssueBody(report: {
  id: string;
  description: string;
  pageUrl?: string | null;
  pageContext?: unknown;
  screenshotUrl?: string | null;
  reporterName?: string | null;
  reporterEmail?: string | null;
  reporterClerkId?: string | null;
  status?: string;
  createdAt?: Date | string;
  type?: string | null;
  severity?: string | null;
}): string {
  const isFeedback = report.type === 'FEEDBACK';
  const pageUrl = presentPageLocation(report.pageUrl);
  const ctx = presentPageContextValue(report.pageContext);
  const lines: string[] = [
    isFeedback
      ? '## Feedback (from ConferenceOS)'
      : '## Bug report (from ConferenceOS)',
    '',
    report.description.trim(),
    '',
    '---',
    '',
    '### Reporter',
    `- **Name:** ${report.reporterName?.trim() || '—'}`,
    `- **Email:** ${report.reporterEmail?.trim() || '—'}`,
    `- **Clerk ID:** ${report.reporterClerkId?.trim() || '—'}`,
    '',
    '### Page context',
    `- **Page URL:** ${pageUrl?.trim() || '—'}`,
  ];

  if (ctx && typeof ctx === 'object') {
    const c = ctx as BugReportPageContext;
    if (c.pathname) lines.push(`- **Pathname:** ${c.pathname}`);
    if (c.viewport) {
      lines.push(
        `- **Viewport:** ${c.viewport.width}×${c.viewport.height}`
      );
    }
    if (c.userAgent) lines.push(`- **User-Agent:** \`${c.userAgent}\``);
    if (c.capturedAt) lines.push(`- **Captured at:** ${c.capturedAt}`);
    if (c.qaWalkthrough) lines.push(`- **QA walkthrough:** yes`);
    if (c.qaPageKey) lines.push(`- **QA page key:** \`${c.qaPageKey}\``);
    if (c.errorCode) lines.push(`- **Error code:** \`${c.errorCode}\``);
    // Always backtick source so client-supplied tokens cannot break Markdown.
    if (c.source) lines.push(`- **Source:** \`${c.source}\``);
  } else if (typeof ctx === 'string' && ctx) {
    lines.push(`- **Raw context:** ${ctx.slice(0, DEFAULT_SHORT_TEXT_MAX)}`);
  }

  if (report.screenshotUrl) {
    lines.push('', `### Screenshot`, report.screenshotUrl);
  }

  lines.push(
    '',
    '### Internal',
    `- **BugReport id:** \`${report.id}\``,
    `- **Type:** ${report.type ?? 'BUG'}`,
    report.severity ? `- **Severity:** ${report.severity}` : '',
    `- **Status:** ${report.status ?? 'OPEN'}`,
    report.createdAt
      ? `- **Created:** ${iso(report.createdAt)}`
      : ''
  );

  return lines.filter((l) => l !== undefined).join('\n');
}

export type GitHubIssueCreateResult =
  | { ok: true; url: string; number: number }
  | { ok: false; reason: 'unconfigured' | 'api_error'; message: string };

/**
 * Create a GitHub issue for a bug report. Never throws for missing config —
 * returns `{ ok: false, reason: 'unconfigured' }` so callers stay graceful.
 */
export async function createGitHubIssueFromBugReport(
  report: {
    id: string;
    title: string;
    description: string;
    pageUrl?: string | null;
    pageContext?: unknown;
    screenshotUrl?: string | null;
    reporterName?: string | null;
    reporterEmail?: string | null;
    reporterClerkId?: string | null;
    status?: string;
    createdAt?: Date | string;
    type?: string | null;
    severity?: string | null;
  },
  options: {
    env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    /** Override the default feedback/bug label pair (e.g. QA-sourced mirror). */
    labels?: string[];
  } = {}
): Promise<GitHubIssueCreateResult> {
  const env = options.env ?? process.env;
  const config = getGitHubBugReportConfig(env);
  if (!config) {
    return {
      ok: false,
      reason: 'unconfigured',
      message: 'GitHub bug-report integration is not configured.',
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const isFeedback = report.type === 'FEEDBACK';
  const title = report.title.slice(0, 200);
  const body = buildGitHubIssueBody(report);
  const labels = options.labels ?? (isFeedback ? ['feedback'] : ['bug']);

  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${config.owner}/${config.repo}/issues`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'ConferenceOS-BugReporter',
        },
        body: JSON.stringify({
          title: isFeedback ? `[Feedback] ${title}` : `[BugReport] ${title}`,
          body,
          labels,
        }),
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        reason: 'api_error',
        message: `GitHub API ${res.status}: ${text.slice(0, 300) || res.statusText}`,
      };
    }

    const data = (await res.json()) as { html_url?: string; number?: number };
    if (!data.html_url || typeof data.number !== 'number') {
      return {
        ok: false,
        reason: 'api_error',
        message: 'GitHub API returned an unexpected response.',
      };
    }
    return { ok: true, url: data.html_url, number: data.number };
  } catch (err) {
    return {
      ok: false,
      reason: 'api_error',
      message:
        err instanceof Error ? err.message : 'Failed to reach GitHub API.',
    };
  }
}
