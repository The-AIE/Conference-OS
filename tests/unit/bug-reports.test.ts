/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from 'vitest';
import {
  bugReportsToCsv,
  bugReportsToJson,
  buildGitHubIssueBody,
  createGitHubIssueFromBugReport,
  isBugReportSeverity,
  isBugReportStatus,
  isBugReportType,
  isGitHubBugReportConfigured,
  normalizeCreateBugReportInput,
  normalizePageContext,
  shapeBugReportsForExport,
  type BugReportLike,
} from '@/lib/bug-reports';
import { InputSecurityError } from '@/lib/input-security';

function sampleRow(overrides: Partial<BugReportLike> = {}): BugReportLike {
  return {
    id: 'br_1',
    status: 'OPEN',
    type: 'BUG',
    severity: 'MEDIUM',
    title: 'Broken register button',
    description: 'Clicking Register does nothing on mobile.',
    pageUrl: 'https://example.com/events/demo/register',
    pageContext: {
      pathname: '/events/demo/register',
      pageUrl: 'https://example.com/events/demo/register',
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 Test',
      capturedAt: '2026-07-22T12:00:00.000Z',
    },
    screenshotUrl: null,
    reporterName: 'Ada Lovelace',
    reporterEmail: 'ada@example.com',
    reporterClerkId: 'user_ada',
    eventId: null,
    githubIssueUrl: null,
    createdAt: new Date('2026-07-22T12:00:00.000Z'),
    updatedAt: new Date('2026-07-22T12:00:00.000Z'),
    ...overrides,
  };
}

describe('bug reports (#291 / #292 core)', () => {
  describe('(a) report creation persists page context + reporter', () => {
    it('normalizes title/description and keeps page context + reporter fields', () => {
      const normalized = normalizeCreateBugReportInput({
        title: '  Checkout crash  ',
        description: ' Stripe modal freezes after card entry. ',
        pageUrl: 'https://example.com/events/demo/register',
        pageContext: {
          pathname: '/events/demo/register',
          pageUrl: 'https://example.com/events/demo/register',
          viewport: { width: 1280, height: 720 },
          userAgent: 'Mozilla/5.0 Vitest',
          capturedAt: '2026-07-22T15:00:00.000Z',
        },
        screenshotUrl: 'https://cdn.example.com/shot.png',
        reporterName: '  Grace Hopper  ',
        reporterEmail: 'Grace.Hopper@Example.COM',
        reporterClerkId: 'user_grace',
        eventId: 'evt_1',
      });

      expect(normalized.status).toBe('OPEN');
      // Backward compatible: omitted type defaults to BUG (#292 delta).
      expect(normalized.type).toBe('BUG');
      expect(normalized.severity).toBeNull();
      expect(normalized.title).toBe('Checkout crash');
      expect(normalized.description).toContain('Stripe modal freezes');
      expect(normalized.pageUrl).toBe('https://example.com/events/demo/register');
      expect(normalized.screenshotUrl).toBe('https://cdn.example.com/shot.png');
      expect(normalized.reporterName).toBe('Grace Hopper');
      expect(normalized.reporterEmail).toBe('Grace.Hopper@example.com');
      expect(normalized.reporterClerkId).toBe('user_grace');
      expect(normalized.eventId).toBe('evt_1');
      expect(normalized.pageContext).toEqual({
        pathname: '/events/demo/register',
        pageUrl: 'https://example.com/events/demo/register',
        viewport: { width: 1280, height: 720 },
        userAgent: 'Mozilla/5.0 Vitest',
        capturedAt: '2026-07-22T15:00:00.000Z',
      });
    });

    it('defaults type to BUG when omitted and accepts FEEDBACK + bug severity', () => {
      const omitted = normalizeCreateBugReportInput({
        title: 'Legacy caller',
        description: 'No type field supplied.',
      });
      expect(omitted.type).toBe('BUG');
      expect(omitted.severity).toBeNull();

      const feedback = normalizeCreateBugReportInput({
        title: 'Wishlist item',
        description: 'Please add dark mode for the schedule.',
        type: 'FEEDBACK',
        // Severity is ignored / nulled for feedback.
        severity: 'HIGH',
      });
      expect(feedback.type).toBe('FEEDBACK');
      expect(feedback.severity).toBeNull();

      const bugWithSeverity = normalizeCreateBugReportInput({
        title: 'Checkout 500',
        description: 'Server error on submit.',
        type: 'BUG',
        severity: 'CRITICAL',
      });
      expect(bugWithSeverity.type).toBe('BUG');
      expect(bugWithSeverity.severity).toBe('CRITICAL');

      const caseInsensitive = normalizeCreateBugReportInput({
        title: 'Case check',
        description: 'Lowercase tokens should normalize.',
        type: 'feedback',
        severity: 'low',
      });
      expect(caseInsensitive.type).toBe('FEEDBACK');
      expect(caseInsensitive.severity).toBeNull();
    });

    it('rejects title, description, name, and email past the hard caps (#2341)', () => {
      // These limits live in normalizeCreateBugReportInput (and normalizeEmail).
      // Raising or deleting a cap makes the matching assertion fail.
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'T'.repeat(201),
          description: 'short',
        })
      ).toThrow(InputSecurityError);
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'T'.repeat(200),
          description: 'short',
        })
      ).not.toThrow();

      expect(() =>
        normalizeCreateBugReportInput({
          title: 'short',
          description: 'D'.repeat(20_001),
        })
      ).toThrow(InputSecurityError);
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'short',
          description: 'D'.repeat(20_000),
        })
      ).not.toThrow();

      expect(() =>
        normalizeCreateBugReportInput({
          title: 'short',
          description: 'short',
          reporterName: 'N'.repeat(121),
        })
      ).toThrow(/Name must be 120 characters or fewer/);
      expect(
        normalizeCreateBugReportInput({
          title: 'short',
          description: 'short',
          reporterName: 'N'.repeat(120),
        }).reporterName
      ).toHaveLength(120);

      const overEmail = `${'a'.repeat(243)}@example.com`;
      const atEmail = `${'a'.repeat(242)}@example.com`;
      expect(overEmail).toHaveLength(255);
      expect(atEmail).toHaveLength(254);
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'short',
          description: 'short',
          reporterEmail: overEmail,
        })
      ).toThrow(/Email must be 254 characters or fewer/);
      expect(
        normalizeCreateBugReportInput({
          title: 'short',
          description: 'short',
          reporterEmail: atEmail,
        }).reporterEmail
      ).toBe(atEmail);
    });

    it('rejects invalid type and severity with InputSecurityError', () => {
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Bad type',
          description: 'Should not accept FEATURE_REQUEST.',
          type: 'FEATURE_REQUEST',
        })
      ).toThrow(InputSecurityError);
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Bad type',
          description: 'Should not accept FEATURE_REQUEST.',
          type: 'FEATURE_REQUEST',
        })
      ).toThrow(/Type must be BUG or FEEDBACK/);

      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Bad severity',
          description: 'Should not accept BLOCKER.',
          type: 'BUG',
          severity: 'BLOCKER',
        })
      ).toThrow(InputSecurityError);
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Bad severity',
          description: 'Should not accept BLOCKER.',
          type: 'BUG',
          severity: 'BLOCKER',
        })
      ).toThrow(/Severity must be LOW, MEDIUM, HIGH, or CRITICAL/);

      expect(isBugReportType('BUG')).toBe(true);
      expect(isBugReportType('FEEDBACK')).toBe(true);
      expect(isBugReportType('FEATURE_REQUEST')).toBe(false);
      expect(isBugReportSeverity('CRITICAL')).toBe(true);
      expect(isBugReportSeverity('BLOCKER')).toBe(false);
    });

    it('rejects non-string type/severity instead of coercing (Codex review: String(["FEEDBACK"]) === "FEEDBACK")', () => {
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Array type',
          description: 'Should not coerce an array into a valid type.',
          // @ts-expect-error — intentionally malformed input, matching what
          // an untyped/raw JSON caller could actually send at runtime.
          type: ['FEEDBACK'],
        })
      ).toThrow(/Type must be BUG or FEEDBACK/);

      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Array severity',
          description: 'Should not coerce an array into a valid severity.',
          type: 'BUG',
          // @ts-expect-error — same as above, for severity.
          severity: ['HIGH'],
        })
      ).toThrow(/Severity must be LOW, MEDIUM, HIGH, or CRITICAL/);

      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Object type',
          description: 'Should not coerce an object into a valid type.',
          // @ts-expect-error — same, for a plain object.
          type: { toString: () => 'BUG' },
        })
      ).toThrow(InputSecurityError);
    });

    it('accepts relative page paths and clamps hostile pageContext payloads', () => {
      const normalized = normalizeCreateBugReportInput({
        title: '404 loop',
        description: 'Keeps redirecting.',
        pageUrl: '/events/demo/missing',
        pageContext: {
          pathname: '/events/demo/missing',
          viewport: { width: 999999, height: -5 },
          userAgent: 'x'.repeat(5_000),
          evil: { nested: true },
        },
        reporterEmail: '',
      });

      expect(normalized.pageUrl).toBe('/events/demo/missing');
      expect(normalized.pageContext?.viewport).toEqual({
        width: 100_000,
        height: 0,
      });
      expect(normalized.pageContext?.userAgent?.length).toBe(1_024);
      expect(normalized.pageContext).not.toHaveProperty('evil');
      expect(normalized.reporterEmail).toBeNull();
    });

    it.each([
      [
        'query only',
        'https://example.com/events/demo/register?token=query-only-token',
        '/events/demo/register?token=query-only-token',
        'query-only-token',
      ],
      [
        'fragment only',
        'https://example.com/events/demo/register#fragment-only-token',
        '/events/demo/register#fragment-only-token',
        'fragment-only-token',
      ],
      [
        'query and fragment',
        'https://example.com/events/demo/register?token=combined-query-token#combined-fragment-token',
        '/events/demo/register?token=combined-query-token#combined-fragment-token',
        'combined-query-token',
      ],
    ])(
      'drops the %s from an absolute page URL and from nested context',
      (_label, absolute, relative, token) => {
        const normalized = normalizeCreateBugReportInput({
          title: 'Token in the address',
          description: 'The typed note may still say token=free-text-token.',
          pageUrl: absolute,
          pageContext: {
            pathname: relative,
            pageUrl: absolute,
            viewport: { width: 800, height: 600 },
          },
          screenshotUrl:
            'https://cdn.example.com/shot.png?signature=synthetic-upload-sig',
        });

        expect(normalized.pageUrl).toBe(
          'https://example.com/events/demo/register',
        );
        expect(normalized.pageContext?.pathname).toBe('/events/demo/register');
        expect(normalized.pageContext?.pageUrl).toBe(
          'https://example.com/events/demo/register',
        );
        expect(normalized.screenshotUrl).toBe(
          'https://cdn.example.com/shot.png?signature=synthetic-upload-sig',
        );
        expect(normalized.description).toContain('free-text-token');
        expect(JSON.stringify(normalized.pageContext)).not.toContain(token);
        expect(normalized.pageUrl).not.toContain(token);
      },
    );

    it('keeps a relative path and drops its query and fragment', () => {
      const normalized = normalizeCreateBugReportInput({
        title: 'Relative address',
        description: 'Only the path is useful.',
        pageUrl: '/events/demo/register?token=relative-query#relative-fragment',
        pageContext: {
          pathname: '/events/demo/register?token=relative-query#relative-fragment',
          pageUrl: '/events/demo/register?token=relative-query#relative-fragment',
        },
      });

      expect(normalized.pageUrl).toBe('/events/demo/register');
      expect(normalized.pageContext).toMatchObject({
        pathname: '/events/demo/register',
        pageUrl: '/events/demo/register',
      });
      expect(JSON.stringify(normalized)).not.toContain('relative-query');
      expect(JSON.stringify(normalized)).not.toContain('relative-fragment');
    });

    it('rejects an absolute page URL that carries credentials', () => {
      expect(() =>
        normalizeCreateBugReportInput({
          title: 'Credentialed address',
          description: 'Must not store the userinfo.',
          pageUrl: 'https://user:secret-pass@example.com/events/demo?token=cred-token',
        }),
      ).toThrow(InputSecurityError);
    });

    it('drops a malformed page URL instead of storing the raw value', () => {
      const normalized = normalizeCreateBugReportInput({
        title: 'Malformed address',
        description: 'Unsafe locations are not page context.',
        pageUrl: 'javascript:alert(1)?token=unsafe-token',
        pageContext: {
          pathname: 'javascript:alert(1)?token=unsafe-path-token',
          pageUrl: 'not a url ?token=unsafe-context-token',
        },
      });

      expect(normalized.pageUrl).toBeNull();
      expect(normalized.pageContext?.pathname).toBeUndefined();
      expect(normalized.pageContext?.pageUrl).toBeUndefined();
      expect(JSON.stringify(normalized)).not.toContain('unsafe-token');
      expect(JSON.stringify(normalized)).not.toContain('unsafe-path-token');
      expect(JSON.stringify(normalized)).not.toContain('unsafe-context-token');
    });

    it('normalizePageContext rejects non-objects', () => {
      expect(normalizePageContext(null)).toBeNull();
      expect(normalizePageContext('nope')).toBeNull();
      expect(normalizePageContext([])).toBeNull();
    });

    it('builds a prisma-ready create payload from the normalized input', () => {
      // Mirrors submitBugReportAction write shape without hitting the DB.
      const normalized = normalizeCreateBugReportInput({
        title: 'Widget overlap',
        description: 'FAB covers the primary CTA.',
        pageContext: {
          pathname: '/events/demo',
          viewport: { width: 800, height: 600 },
          userAgent: 'TestAgent',
        },
        reporterName: 'Test User',
        reporterEmail: 'tester@example.com',
        reporterClerkId: 'user_test',
      });

      const createData = {
        ...normalized,
        pageContext: normalized.pageContext,
      };

      expect(createData.status).toBe('OPEN');
      expect(createData.pageContext).toMatchObject({
        pathname: '/events/demo',
        userAgent: 'TestAgent',
      });
      expect(createData.reporterName).toBe('Test User');
      expect(createData.reporterEmail).toBe('tester@example.com');
      expect(createData.reporterClerkId).toBe('user_test');
    });
  });

  describe('(b) triage status update', () => {
    it('accepts only OPEN | TRIAGED | CLOSED', () => {
      expect(isBugReportStatus('OPEN')).toBe(true);
      expect(isBugReportStatus('TRIAGED')).toBe(true);
      expect(isBugReportStatus('CLOSED')).toBe(true);
      expect(isBugReportStatus('open')).toBe(false);
      expect(isBugReportStatus('TICKETED')).toBe(false);
      expect(isBugReportStatus('')).toBe(false);
      expect(isBugReportStatus(null)).toBe(false);
    });

    it('applies a status transition on an in-memory row (mirrors action)', () => {
      const row = sampleRow({ status: 'OPEN' });
      const next = 'TRIAGED';
      expect(isBugReportStatus(next)).toBe(true);
      const updated = { ...row, status: next };
      expect(updated.status).toBe('TRIAGED');

      const closed = { ...updated, status: 'CLOSED' as const };
      expect(isBugReportStatus(closed.status)).toBe(true);
      expect(closed.status).toBe('CLOSED');
    });
  });

  describe('(c) export shaping + graceful GitHub when unconfigured', () => {
    it('shapes rows and serializes CSV/JSON with stable columns', () => {
      const rows = [
        sampleRow(),
        sampleRow({
          id: 'br_2',
          status: 'TRIAGED',
          title: 'Typo on homepage',
          description: 'ConferenceOS misspelled',
          reporterEmail: null,
          pageContext: null,
          createdAt: '2026-07-21T09:00:00.000Z',
          updatedAt: '2026-07-21T10:00:00.000Z',
        }),
      ];

      const shaped = shapeBugReportsForExport(rows);
      expect(shaped).toHaveLength(2);
      expect(shaped[0]).toMatchObject({
        id: 'br_1',
        status: 'OPEN',
        type: 'BUG',
        severity: 'MEDIUM',
        title: 'Broken register button',
        reporterEmail: 'ada@example.com',
        createdAt: '2026-07-22T12:00:00.000Z',
      });
      expect(shaped[0].pageContext).toContain('viewport');
      expect(shaped[1].pageContext).toBe('');

      const csv = bugReportsToCsv(rows);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain('id,status,type,severity,title,description');
      expect(csv).toContain('Broken register button');
      expect(csv).toContain('Typo on homepage');
      expect(csv).toContain('ada@example.com');
      expect(csv).toContain('MEDIUM');

      const json = bugReportsToJson(rows);
      const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
      expect(parsed).toHaveLength(2);
      expect(parsed[0].id).toBe('br_1');
      expect(parsed[0].type).toBe('BUG');
      expect(parsed[0].severity).toBe('MEDIUM');
      expect(parsed[1].status).toBe('TRIAGED');
    });

    it('neutralizes CSV formula injection in titles', () => {
      const csv = bugReportsToCsv([
        sampleRow({ title: '=cmd|"/c calc"!A0', description: 'safe' }),
      ]);
      expect(csv).toContain("'=cmd");
    });

    it('reports GitHub as unconfigured when env is missing', () => {
      expect(isGitHubBugReportConfigured({})).toBe(false);
      expect(
        isGitHubBugReportConfigured({
          GITHUB_BUGREPORT_TOKEN: 'placeholder',
          GITHUB_BUGREPORT_REPO: 'mrhinkle/conference-os',
        })
      ).toBe(false);
      expect(
        isGitHubBugReportConfigured({
          GITHUB_BUGREPORT_TOKEN: 'ghp_real',
          GITHUB_BUGREPORT_REPO: 'not-a-repo',
        })
      ).toBe(false);
      expect(
        isGitHubBugReportConfigured({
          GITHUB_BUGREPORT_TOKEN: 'ghp_real',
          GITHUB_BUGREPORT_REPO: 'mrhinkle/conference-os',
        })
      ).toBe(true);
    });

    it('skips GitHub issue creation gracefully when unconfigured (no fetch)', async () => {
      const fetchImpl = vi.fn();
      const result = await createGitHubIssueFromBugReport(sampleRow(), {
        env: {},
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      expect(result).toEqual({
        ok: false,
        reason: 'unconfigured',
        message: 'GitHub bug-report integration is not configured.',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('creates a GitHub issue when configured and stores the returned URL shape', async () => {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          html_url: 'https://github.com/mrhinkle/conference-os/issues/99',
          number: 99,
        }),
      });

      const result = await createGitHubIssueFromBugReport(sampleRow(), {
        env: {
          GITHUB_BUGREPORT_TOKEN: 'ghp_test_token',
          GITHUB_BUGREPORT_REPO: 'mrhinkle/conference-os',
        },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(result).toEqual({
        ok: true,
        url: 'https://github.com/mrhinkle/conference-os/issues/99',
        number: 99,
      });
      expect(fetchImpl).toHaveBeenCalledOnce();
      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'https://api.github.com/repos/mrhinkle/conference-os/issues'
      );
      expect(init.method).toBe('POST');
      const body = JSON.parse(String(init.body)) as {
        title: string;
        body: string;
        labels: string[];
      };
      expect(body.title).toContain('Broken register button');
      expect(body.labels).toContain('bug');
      expect(body.body).toContain('ada@example.com');
      expect(body.body).toContain('/events/demo/register');
    });

    it('buildGitHubIssueBody includes reporter + page context', () => {
      const body = buildGitHubIssueBody(sampleRow());
      expect(body).toContain('Ada Lovelace');
      expect(body).toContain('ada@example.com');
      expect(body).toContain('user_ada');
      expect(body).toContain('390×844');
      expect(body).toContain('br_1');
    });

    it('redacts a legacy structured page location on export without scanning free text', () => {
      const legacy = sampleRow({
        title: 'Legacy row',
        description: 'The note itself says token=free-text-token.',
        pageUrl:
          'https://example.com/events/demo/register?token=legacy-query#legacy-fragment',
        pageContext: {
          pathname: '/events/demo/register?token=legacy-path-query#legacy-path-fragment',
          pageUrl:
            'https://example.com/events/demo/register?token=legacy-context-query#legacy-context-fragment',
          viewport: { width: 390, height: 844 },
        },
        screenshotUrl:
          'https://cdn.example.com/shot.png?signature=legacy-upload-sig',
      });

      const shaped = shapeBugReportsForExport([legacy]);
      const serialized = `${bugReportsToJson([legacy])}\n${bugReportsToCsv([legacy])}`;

      expect(shaped[0]?.pageUrl).toBe(
        'https://example.com/events/demo/register',
      );
      expect(shaped[0]?.pageContext).toContain('/events/demo/register');
      expect(shaped[0]?.pageContext).toContain('390');
      expect(shaped[0]?.screenshotUrl).toBe(
        'https://cdn.example.com/shot.png?signature=legacy-upload-sig',
      );
      expect(serialized).toContain('free-text-token');
      expect(serialized).toContain('legacy-upload-sig');
      for (const token of [
        'legacy-query',
        'legacy-fragment',
        'legacy-path-query',
        'legacy-path-fragment',
        'legacy-context-query',
        'legacy-context-fragment',
      ]) {
        expect(serialized).not.toContain(token);
      }
    });

    it('redacts a legacy page location in the GitHub mirror independently of export', () => {
      const body = buildGitHubIssueBody(
        sampleRow({
          pageUrl:
            'https://user:mirror-secret@example.com/events/demo/register?token=mirror-query#mirror-fragment',
          pageContext: {
            pathname:
              '/events/demo/register?token=mirror-path-query#mirror-path-fragment',
            pageUrl:
              'https://example.com/events/demo/register?token=mirror-context-query',
            viewport: { width: 390, height: 844 },
          },
          screenshotUrl:
            'https://cdn.example.com/shot.png?signature=mirror-upload-sig',
        }),
      );

      expect(body).toContain('https://example.com/events/demo/register');
      expect(body).toContain('/events/demo/register');
      expect(body).toContain('mirror-upload-sig');
      expect(body).toContain('390×844');
      for (const token of [
        'mirror-secret',
        'mirror-query',
        'mirror-fragment',
        'mirror-path-query',
        'mirror-path-fragment',
        'mirror-context-query',
      ]) {
        expect(body).not.toContain(token);
      }
    });

    it('mirrors a FEEDBACK report with a feedback title/label, not bug (Codex review)', async () => {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          html_url: 'https://github.com/mrhinkle/conference-os/issues/100',
          number: 100,
        }),
      });

      await createGitHubIssueFromBugReport(
        sampleRow({ type: 'FEEDBACK', severity: null }),
        {
          env: {
            GITHUB_BUGREPORT_TOKEN: 'ghp_test_token',
            GITHUB_BUGREPORT_REPO: 'mrhinkle/conference-os',
          },
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }
      );

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(String(init.body)) as {
        title: string;
        labels: string[];
      };
      expect(body.title).toContain('[Feedback]');
      expect(body.title).not.toContain('[BugReport]');
      expect(body.labels).toEqual(['feedback']);
      expect(body.labels).not.toContain('bug');
    });

    it('buildGitHubIssueBody labels a FEEDBACK report distinctly from a bug', () => {
      const bugBody = buildGitHubIssueBody(sampleRow());
      const feedbackBody = buildGitHubIssueBody(
        sampleRow({ type: 'FEEDBACK', severity: null })
      );
      expect(bugBody).toContain('## Bug report');
      expect(feedbackBody).toContain('## Feedback');
      expect(feedbackBody).not.toContain('## Bug report');
    });
  });
});
