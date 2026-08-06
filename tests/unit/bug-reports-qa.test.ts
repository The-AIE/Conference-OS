/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildGitHubIssueBody,
  classifyBugReportSource,
  isQaWalkthroughContext,
  normalizePageContext,
} from '@/lib/bug-reports';

describe('QA / error-boundary pageContext bridge (#1059 / #46)', () => {
  it('preserves qaWalkthrough + qaPageKey through normalizePageContext', () => {
    const normalized = normalizePageContext({
      pathname: '/events/ai-space-jam/schedule',
      qaWalkthrough: true,
      qaPageKey: 'events.schedule',
      evil: { nested: true },
      __proto__: { polluted: true },
    });

    expect(normalized).toMatchObject({
      pathname: '/events/ai-space-jam/schedule',
      qaWalkthrough: true,
      qaPageKey: 'events.schedule',
    });
    expect(normalized).not.toHaveProperty('evil');
    expect(normalized).not.toHaveProperty('polluted');
  });

  it('preserves errorCode + source for error-boundary reports', () => {
    const normalized = normalizePageContext({
      pathname: '/organizer/events/demo',
      errorCode: 'ERR_BOUNDARY_RENDER',
      source: 'error-boundary',
      secretKey: 'should-drop',
    });

    expect(normalized).toMatchObject({
      pathname: '/organizer/events/demo',
      errorCode: 'ERR_BOUNDARY_RENDER',
      source: 'error-boundary',
    });
    expect(normalized).not.toHaveProperty('secretKey');
  });

  it('clamps qaPageKey / errorCode / source lengths', () => {
    const normalized = normalizePageContext({
      qaWalkthrough: true,
      qaPageKey: 'k'.repeat(500),
      errorCode: 'E'.repeat(200),
      source: 's'.repeat(300),
    });

    expect(normalized?.qaPageKey?.length).toBe(128);
    expect(normalized?.errorCode?.length).toBe(64);
    expect(normalized?.source?.length).toBe(128);
  });

  it('isQaWalkthroughContext detects structured and key-only markers', () => {
    expect(isQaWalkthroughContext({ qaWalkthrough: true })).toBe(true);
    expect(isQaWalkthroughContext({ qaPageKey: 'public.home' })).toBe(true);
    expect(isQaWalkthroughContext({ pathname: '/events/x' })).toBe(false);
    expect(isQaWalkthroughContext(null)).toBe(false);
    expect(isQaWalkthroughContext('qa')).toBe(false);
  });

  it('classifyBugReportSource prefers QA, then ERROR, else GENERAL', () => {
    expect(
      classifyBugReportSource({
        pageContext: { qaWalkthrough: true, qaPageKey: 'events.cfp' },
      })
    ).toBe('QA');

    expect(
      classifyBugReportSource({
        pageContext: { source: 'error-boundary', errorCode: 'ERR_X' },
      })
    ).toBe('ERROR');

    expect(
      classifyBugReportSource({
        description: '[code: ERR_BOUNDARY_RENDER · source: error-boundary]\n\nSomething broke.',
      })
    ).toBe('ERROR');

    expect(
      classifyBugReportSource({
        title: 'QA feedback: schedule layout broken',
      })
    ).toBe('QA');

    expect(
      classifyBugReportSource({
        title: 'Button misaligned',
        description: 'Looks off on mobile',
      })
    ).toBe('GENERAL');
  });

  it('buildGitHubIssueBody includes QA and error metadata when present', () => {
    const body = buildGitHubIssueBody({
      id: 'br_qa_1',
      description: 'Schedule grid overflows on tablet.',
      pageUrl: 'https://demo.conferenceos.io/events/ai-space-jam/schedule',
      pageContext: {
        pathname: '/events/ai-space-jam/schedule',
        qaWalkthrough: true,
        qaPageKey: 'events.schedule',
        errorCode: undefined,
        source: undefined,
      },
      reporterEmail: 'qa@example.com',
      status: 'OPEN',
      createdAt: '2026-08-05T12:00:00.000Z',
    });

    expect(body).toContain('QA walkthrough:** yes');
    expect(body).toContain('events.schedule');
    expect(body).toContain('qa@example.com');
  });
});
