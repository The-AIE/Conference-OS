/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * QA walkthrough mode helpers (#1059 thin slice).
 *
 * Fail-closed cookie gate + client-only progress persistence.
 * No schema / no DB — progress lives in localStorage keyed by reviewer email.
 * Cookie is UI-only (never auth). Mirrors demo-session cookie patterns.
 */

import {
  flattenQaPages,
  isQaPageStatus,
  type QaPageStatus,
  QA_PAGE_TREE,
} from '@/lib/qa/page-tree';

// ── Cookie ──────────────────────────────────────────────────

/** UI-only QA mode cookie. Presence means show the top-drop panel. */
export const QA_MODE_COOKIE = 'cos-qa-mode';
/** Canonical value for {@link QA_MODE_COOKIE}. */
export const QA_MODE_COOKIE_VALUE = '1';
/** Max-Age for QA mode cookie (7 days). UI signal only. */
export const QA_MODE_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 7;

/**
 * Returns true when the QA-mode cookie value indicates an active walkthrough.
 * Pure / UI-only — never use for auth decisions.
 */
export function isQaModeCookieActive(
  value: string | null | undefined
): boolean {
  if (value == null) return false;
  const v = value.trim().toLowerCase();
  return v === QA_MODE_COOKIE_VALUE || v === 'true' || v === 'yes';
}

export type QaModeCookieOptions = {
  /** When true, appends `; Secure` (HTTPS only). */
  secure?: boolean;
  /** Cookie name; defaults to {@link QA_MODE_COOKIE}. */
  name?: string;
};

/** Whether a hostname should receive Secure QA cookies. */
export function isSecureQaCookieHost(
  hostname: string | null | undefined
): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  return host !== 'localhost' && host !== '127.0.0.1';
}

/** Derive Secure for browser helpers from `location.hostname`. */
function shouldSecureQaModeCookie(): boolean {
  if (typeof location === 'undefined') return false;
  return isSecureQaCookieHost(location.hostname);
}

/** Build Set-Cookie string for activating QA mode. */
export function buildQaModeCookieWrite(
  options?: QaModeCookieOptions
): string {
  const secureSuffix = options?.secure ? '; Secure' : '';
  const base = `path=/; max-age=${QA_MODE_COOKIE_MAX_AGE_SEC}; samesite=lax${secureSuffix}`;
  return `${options?.name ?? QA_MODE_COOKIE}=${QA_MODE_COOKIE_VALUE}; ${base}`;
}

/** Build Set-Cookie string that clears QA mode (max-age=0). */
export function buildQaModeCookieClear(
  options?: QaModeCookieOptions
): string {
  const secureSuffix = options?.secure ? '; Secure' : '';
  const base = `path=/; max-age=0; samesite=lax${secureSuffix}`;
  return `${options?.name ?? QA_MODE_COOKIE}=; ${base}`;
}

/**
 * Whether the public `?qa=1` URL toggle is allowed in this environment.
 * Fail-closed in production unless `QA_MODE_QUERY_ENABLED=true`.
 * The admin hub always activates via requireAdmin server actions (no query).
 */
export function isQaModeQueryParamAllowed(
  isProductionAuthEnvironment: boolean,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): boolean {
  if (!isProductionAuthEnvironment) return true;
  const raw = (
    env.QA_MODE_QUERY_ENABLED ??
    env.NEXT_PUBLIC_QA_MODE_QUERY_ENABLED ??
    ''
  )
    .trim()
    .toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

const qaModeListeners = new Set<() => void>();

/**
 * Client-side: subscribe to QA mode cookie writes made through
 * setQaModeClient / clearQaModeClient, for useSyncExternalStore. Returns the
 * unsubscribe function.
 */
export function subscribeQaModeClient(listener: () => void): () => void {
  qaModeListeners.add(listener);
  return () => {
    qaModeListeners.delete(listener);
  };
}

function notifyQaModeListeners(): void {
  for (const listener of qaModeListeners) listener();
}

let qaModeActivatedInPage = false;

/**
 * Client-side: true once setQaModeClient ran in this page, until
 * clearQaModeClient. Covers a browser that drops the cookie (a Secure cookie
 * on a plain-http host other than localhost, or cookies blocked), so `?qa=1`
 * still opens the panel there, as it did before the mode moved to the cookie.
 */
export function isQaModeActivatedClient(): boolean {
  return qaModeActivatedInPage;
}

/** Client-side: set the QA mode cookie (`name` defaults to QA_MODE_COOKIE). */
export function setQaModeClient(name: string = QA_MODE_COOKIE): void {
  if (typeof document === 'undefined') return;
  document.cookie = buildQaModeCookieWrite({
    secure: shouldSecureQaModeCookie(),
    name,
  });
  qaModeActivatedInPage = true;
  notifyQaModeListeners();
}

/** Client-side: clear the QA mode cookie (`name` defaults to QA_MODE_COOKIE). */
export function clearQaModeClient(name: string = QA_MODE_COOKIE): void {
  if (typeof document === 'undefined') return;
  document.cookie = buildQaModeCookieClear({
    secure: shouldSecureQaModeCookie(),
    name,
  });
  qaModeActivatedInPage = false;
  notifyQaModeListeners();
}

/** Read a cookie by name from document.cookie. */
export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return match[1] ?? null;
  }
}

// ── Progress snapshot (localStorage) ────────────────────────

export type QaPageProgressEntry = {
  status: QaPageStatus;
  updatedAt: string;
};

export type QaProgressSnapshot = {
  /** Reviewer email — required key for persistence. */
  email: string;
  /** Optional walkthrough label (e.g. "pre-Mercury ship"). */
  label: string;
  startedAt: string;
  /** pageKey → status entry */
  pages: Record<string, QaPageProgressEntry>;
};

const STORAGE_PREFIX = 'cos-qa-progress:';

function storageKey(email: string): string {
  return `${STORAGE_PREFIX}${email.trim().toLowerCase()}`;
}

function isValidEmail(email: string): boolean {
  const t = email.trim();
  return t.length > 3 && t.includes('@') && t.length < 320;
}

/** Read progress snapshot for an email from localStorage. */
export function readQaProgress(email: string): QaProgressSnapshot | null {
  if (typeof window === 'undefined' || !isValidEmail(email)) return null;
  try {
    const raw = window.localStorage.getItem(storageKey(email));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.email !== 'string' || typeof obj.startedAt !== 'string') {
      return null;
    }
    const pages: Record<string, QaPageProgressEntry> = {};
    if (obj.pages && typeof obj.pages === 'object' && !Array.isArray(obj.pages)) {
      for (const [k, v] of Object.entries(obj.pages as Record<string, unknown>)) {
        if (
          v &&
          typeof v === 'object' &&
          !Array.isArray(v) &&
          isQaPageStatus((v as Record<string, unknown>).status) &&
          typeof (v as Record<string, unknown>).updatedAt === 'string'
        ) {
          pages[k] = {
            status: (v as QaPageProgressEntry).status,
            updatedAt: (v as QaPageProgressEntry).updatedAt,
          };
        }
      }
    }
    // The expanded registry collapsed this historical duplicate route into
    // organizer.bug-reports. Preserve existing local progress under the
    // canonical key instead of silently orphaning it.
    if (pages['admin.bug-reports'] && !pages['organizer.bug-reports']) {
      pages['organizer.bug-reports'] = pages['admin.bug-reports'];
    }
    delete pages['admin.bug-reports'];
    return {
      email: obj.email,
      label: typeof obj.label === 'string' ? obj.label : '',
      startedAt: obj.startedAt,
      pages,
    };
  } catch {
    return null;
  }
}

/** Write / overwrite progress snapshot. */
function writeQaProgress(snapshot: QaProgressSnapshot): boolean {
  if (typeof window === 'undefined' || !isValidEmail(snapshot.email)) return false;
  try {
    window.localStorage.setItem(
      storageKey(snapshot.email),
      JSON.stringify(snapshot)
    );
    return true;
  } catch {
    return false;
  }
}

/** Ensure a snapshot exists for the email; create empty one if missing. */
export function ensureQaProgress(
  email: string,
  label = ''
): QaProgressSnapshot | null {
  if (!isValidEmail(email)) return null;
  const existing = readQaProgress(email);
  if (existing) return existing;
  const snapshot: QaProgressSnapshot = {
    email: email.trim().toLowerCase(),
    label,
    startedAt: new Date().toISOString(),
    pages: {},
  };
  writeQaProgress(snapshot);
  return snapshot;
}

/** Set status for a single page key; returns updated snapshot or null. */
export function setPageStatus(
  email: string,
  pageKey: string,
  status: QaPageStatus
): QaProgressSnapshot | null {
  const snap = ensureQaProgress(email);
  if (!snap) return null;
  snap.pages[pageKey] = {
    status,
    updatedAt: new Date().toISOString(),
  };
  writeQaProgress(snap);
  return snap;
}

export type QaProgressSummary = {
  total: number;
  reviewed: number;
  inProgress: number;
  blocked: number;
  notStarted: number;
};

/** Count statuses across the registry (missing keys = not_started). */
export function qaProgressSummary(
  snapshot: QaProgressSnapshot | null,
  pageKeys?: readonly string[]
): QaProgressSummary {
  const keys = pageKeys ?? flattenQaPages(QA_PAGE_TREE).map((leaf) => leaf.key);
  const total = keys.length;
  let reviewed = 0;
  let inProgress = 0;
  let blocked = 0;
  if (snapshot) {
    for (const key of keys) {
      const entry = snapshot.pages[key];
      if (!entry) continue;
      if (entry.status === 'reviewed') reviewed += 1;
      else if (entry.status === 'in_progress') inProgress += 1;
      else if (entry.status === 'blocked') blocked += 1;
    }
  }
  const notStarted = Math.max(0, total - reviewed - inProgress - blocked);
  return { total, reviewed, inProgress, blocked, notStarted };
}

/** Export snapshot as pretty JSON string for download / copy. */
export function exportQaProgressJson(
  snapshot: QaProgressSnapshot | null,
  pageKeys?: readonly string[]
): string {
  if (!snapshot) {
    return JSON.stringify({ error: 'no progress' }, null, 2);
  }
  const summary = qaProgressSummary(snapshot, pageKeys);
  return JSON.stringify(
    {
      ...snapshot,
      summary,
      exportedAt: new Date().toISOString(),
    },
    null,
    2
  );
}
