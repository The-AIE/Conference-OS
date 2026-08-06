/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QA_MODE_COOKIE,
  QA_MODE_COOKIE_VALUE,
  isQaModeCookieActive,
  isSecureQaCookieHost,
  buildQaModeCookieWrite,
  buildQaModeCookieClear,
  qaProgressSummary,
  exportQaProgressJson,
  isQaModeQueryParamAllowed,
  type QaProgressSnapshot,
} from '@/lib/qa/qa-mode';
import {
  countQaPages,
  findPageByPathname,
  flattenQaPages,
  isQaPageStatus,
  QA_PAGE_TREE,
} from '@/lib/qa/page-tree';

describe('QA mode cookie helpers (#1059)', () => {
  it('exposes stable cookie name and value', () => {
    expect(QA_MODE_COOKIE).toBe('cos-qa-mode');
    expect(QA_MODE_COOKIE_VALUE).toBe('1');
  });

  it('isQaModeCookieActive is true only for known truthy values', () => {
    expect(isQaModeCookieActive('1')).toBe(true);
    expect(isQaModeCookieActive('true')).toBe(true);
    expect(isQaModeCookieActive('YES')).toBe(true);
    expect(isQaModeCookieActive('0')).toBe(false);
    expect(isQaModeCookieActive('')).toBe(false);
    expect(isQaModeCookieActive(null)).toBe(false);
    expect(isQaModeCookieActive(undefined)).toBe(false);
    expect(isQaModeCookieActive('admin')).toBe(false);
  });

  it('isSecureQaCookieHost is true only for non-localhost hosts', () => {
    expect(isSecureQaCookieHost('conference-os-vercel.vercel.app')).toBe(true);
    expect(isSecureQaCookieHost('example.com')).toBe(true);
    expect(isSecureQaCookieHost('localhost')).toBe(false);
    expect(isSecureQaCookieHost('127.0.0.1')).toBe(false);
    expect(isSecureQaCookieHost(null)).toBe(false);
  });

  it('buildQaModeCookieWrite includes Secure when requested', () => {
    const write = buildQaModeCookieWrite({ secure: true });
    expect(write).toContain(`${QA_MODE_COOKIE}=1`);
    expect(write).toMatch(/;\s*Secure\b/);
    expect(write).toContain('path=/');
    expect(write).toContain('samesite=lax');
  });

  it('buildQaModeCookieWrite omits Secure by default', () => {
    const write = buildQaModeCookieWrite();
    expect(write).not.toMatch(/;\s*Secure\b/i);
  });

  it('buildQaModeCookieClear sets max-age=0', () => {
    const clear = buildQaModeCookieClear({ secure: true });
    expect(clear).toContain('max-age=0');
    expect(clear).toMatch(/;\s*Secure\b/);
  });
});

describe('QA page tree (#1059)', () => {
  it('has a non-empty hierarchy with unique leaf keys', () => {
    const leaves = flattenQaPages(QA_PAGE_TREE);
    expect(leaves.length).toBeGreaterThan(10);
    const keys = leaves.map((l) => l.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('countQaPages matches flatten length', () => {
    expect(countQaPages()).toBe(flattenQaPages().length);
  });

  it('isQaPageStatus validates known statuses', () => {
    expect(isQaPageStatus('not_started')).toBe(true);
    expect(isQaPageStatus('reviewed')).toBe(true);
    expect(isQaPageStatus('blocked')).toBe(true);
    expect(isQaPageStatus('done')).toBe(false);
    expect(isQaPageStatus(null)).toBe(false);
  });

  it('findPageByPathname matches static and param routes', () => {
    expect(findPageByPathname('/')?.key).toBe('public.home');
    expect(findPageByPathname('/events')?.key).toBe('public.events-index');
    expect(findPageByPathname('/events/ai-space-jam')?.key).toBe(
      'events.landing'
    );
    expect(
      findPageByPathname('/events/ai-space-jam/schedule')?.key
    ).toBe('events.schedule');
    expect(
      findPageByPathname('/organizer/events/ai-space-jam/cfp')?.key
    ).toBe('organizer.cfp');
    expect(findPageByPathname('/completely/unknown/path')).toBe(null);
  });

  it('prefers the most specific (longest) pattern', () => {
    const leaf = findPageByPathname(
      '/events/ai-space-jam/schedule/sess-123'
    );
    expect(leaf?.key).toBe('events.session');
  });
});

describe('QA progress summary + export', () => {
  const total = countQaPages();

  it('empty snapshot counts everything as not_started', () => {
    const summary = qaProgressSummary(null);
    expect(summary.total).toBe(total);
    expect(summary.reviewed).toBe(0);
    expect(summary.notStarted).toBe(total);
  });

  it('counts statuses correctly', () => {
    const snapshot: QaProgressSnapshot = {
      email: 'qa@example.com',
      label: 'smoke',
      startedAt: '2026-08-05T00:00:00.000Z',
      pages: {
        'public.home': {
          status: 'reviewed',
          updatedAt: '2026-08-05T01:00:00.000Z',
        },
        'events.landing': {
          status: 'in_progress',
          updatedAt: '2026-08-05T01:00:00.000Z',
        },
        'events.schedule': {
          status: 'blocked',
          updatedAt: '2026-08-05T01:00:00.000Z',
        },
      },
    };
    const summary = qaProgressSummary(snapshot);
    expect(summary.reviewed).toBe(1);
    expect(summary.inProgress).toBe(1);
    expect(summary.blocked).toBe(1);
    expect(summary.notStarted).toBe(total - 3);
  });

  it('exportQaProgressJson includes summary and exportedAt', () => {
    const snapshot: QaProgressSnapshot = {
      email: 'qa@example.com',
      label: '',
      startedAt: '2026-08-05T00:00:00.000Z',
      pages: {},
    };
    const json = exportQaProgressJson(snapshot);
    const parsed = JSON.parse(json) as {
      email: string;
      summary: { total: number };
      exportedAt: string;
    };
    expect(parsed.email).toBe('qa@example.com');
    expect(parsed.summary.total).toBe(total);
    expect(parsed.exportedAt).toBeTruthy();
  });

  it('exportQaProgressJson handles null snapshot', () => {
    const json = exportQaProgressJson(null);
    expect(JSON.parse(json)).toEqual({ error: 'no progress' });
  });
});

// localStorage-backed helpers need a minimal window mock
describe('QA progress localStorage helpers', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
  });

  it('ensureQaProgress creates and re-reads a snapshot', async () => {
    const { ensureQaProgress, readQaProgress, setPageStatus } = await import(
      '@/lib/qa/qa-mode'
    );
    const created = ensureQaProgress('Reviewer@Example.com', 'pre-Mercury');
    expect(created).not.toBeNull();
    expect(created!.email).toBe('reviewer@example.com');
    expect(created!.label).toBe('pre-Mercury');

    const reread = readQaProgress('reviewer@example.com');
    expect(reread?.startedAt).toBe(created!.startedAt);

    const updated = setPageStatus(
      'reviewer@example.com',
      'public.home',
      'reviewed'
    );
    expect(updated?.pages['public.home']?.status).toBe('reviewed');

    const again = readQaProgress('reviewer@example.com');
    expect(again?.pages['public.home']?.status).toBe('reviewed');
  });

  it('rejects invalid emails', async () => {
    const { ensureQaProgress, setPageStatus } = await import('@/lib/qa/qa-mode');
    expect(ensureQaProgress('')).toBeNull();
    expect(ensureQaProgress('not-an-email')).toBeNull();
    expect(setPageStatus('bad', 'public.home', 'reviewed')).toBeNull();
  });
});

describe('QA mode query param gate (#1059)', () => {
  it('allows ?qa=1 outside production auth environments', () => {
    expect(isQaModeQueryParamAllowed(false, {})).toBe(true);
  });

  it('fails closed in production unless QA_MODE_QUERY_ENABLED', () => {
    expect(isQaModeQueryParamAllowed(true, {})).toBe(false);
    expect(
      isQaModeQueryParamAllowed(true, { QA_MODE_QUERY_ENABLED: 'true' })
    ).toBe(true);
    expect(
      isQaModeQueryParamAllowed(true, {
        NEXT_PUBLIC_QA_MODE_QUERY_ENABLED: '1',
      })
    ).toBe(true);
    expect(
      isQaModeQueryParamAllowed(true, { QA_MODE_QUERY_ENABLED: 'no' })
    ).toBe(false);
  });
});
