/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildOutboundReplySubject,
  buildReferencesHeader,
  formatAngleMessageId,
  prepareOutboundBody,
} from '@/lib/support/outbound-core';
import { slugifySupportQueueName } from '@/lib/support/queue-slug';
import {
  canTransitionSupportCaseStatus,
  isSupportCaseStatus,
  nextSupportCaseStatuses,
  supportCaseStatusSideEffects,
} from '@/lib/support/status';
import { formatCaseSubjectToken } from '@/lib/support/thread';

describe('buildOutboundReplySubject', () => {
  it('adds [CASE-nnn] and Re: when missing', () => {
    expect(buildOutboundReplySubject(42, 'Booth questions')).toBe(
      'Re: [CASE-42] Booth questions'
    );
  });

  it('preserves existing token and adds Re:', () => {
    expect(buildOutboundReplySubject(7, '[CASE-7] Invoice')).toBe(
      'Re: [CASE-7] Invoice'
    );
  });

  it('does not double Re:', () => {
    expect(buildOutboundReplySubject(3, 'Re: [CASE-3] Already')).toBe(
      'Re: [CASE-3] Already'
    );
  });
});

describe('thread headers for outbound', () => {
  it('formats angle brackets', () => {
    expect(formatAngleMessageId('abc@host')).toBe('<abc@host>');
    expect(formatAngleMessageId('<ABC@Host>')).toBe('<abc@host>');
  });

  it('builds References oldest→newest without dupes', () => {
    expect(
      buildReferencesHeader(['a@x', 'b@y', 'A@X'], 'c@z')
    ).toBe('<a@x> <b@y> <c@z>');
  });

  it('returns null when empty', () => {
    expect(buildReferencesHeader([], null)).toBeNull();
  });
});

describe('prepareOutboundBody', () => {
  it('escapes plain text and keeps newlines as breaks', () => {
    const r = prepareOutboundBody('Hello & team\n\nLine two');
    expect(r.bodyText).toContain('Hello & team');
    expect(r.html).toContain('Hello &amp; team');
    expect(r.html).toContain('<p>');
    expect(r.bodyHtmlSanitized).toBeTruthy();
  });

  it('sanitizes HTML-looking bodies', () => {
    const r = prepareOutboundBody('<p>Hi</p><script>alert(1)</script>');
    expect(r.bodyHtmlSanitized).toContain('<p>Hi</p>');
    expect(r.bodyHtmlSanitized).not.toContain('script');
  });
});

describe('support case status lifecycle', () => {
  it('accepts known statuses', () => {
    expect(isSupportCaseStatus('OPEN')).toBe(true);
    expect(isSupportCaseStatus('ticket')).toBe(false);
  });

  it('allows happy-path transitions', () => {
    expect(canTransitionSupportCaseStatus('OPEN', 'PENDING')).toBe(true);
    expect(canTransitionSupportCaseStatus('PENDING', 'RESOLVED')).toBe(true);
    expect(canTransitionSupportCaseStatus('RESOLVED', 'CLOSED')).toBe(true);
  });

  it('allows reopen from RESOLVED/CLOSED to OPEN', () => {
    expect(canTransitionSupportCaseStatus('RESOLVED', 'OPEN')).toBe(true);
    expect(canTransitionSupportCaseStatus('CLOSED', 'OPEN')).toBe(true);
  });

  it('rejects invalid jumps that skip the matrix', () => {
    // CLOSED cannot go directly to PENDING
    expect(canTransitionSupportCaseStatus('CLOSED', 'PENDING')).toBe(false);
  });

  it('lists next statuses without current', () => {
    expect(nextSupportCaseStatuses('OPEN')).toEqual([
      'PENDING',
      'RESOLVED',
      'CLOSED',
    ]);
  });

  it('stamps resolvedAt for RESOLVED/CLOSED and clears for OPEN', () => {
    const now = new Date('2026-07-28T12:00:00Z');
    expect(supportCaseStatusSideEffects('RESOLVED', now).resolvedAt).toEqual(
      now
    );
    expect(supportCaseStatusSideEffects('OPEN', now).resolvedAt).toBeNull();
  });
});

describe('queue slug', () => {
  it('kebab-cases display names', () => {
    expect(slugifySupportQueueName('VIP Sponsors')).toBe('vip-sponsors');
    expect(slugifySupportQueueName('  ')).toBe('queue');
  });
});

describe('case subject token', () => {
  it('formats CASE token used in subjects', () => {
    expect(formatCaseSubjectToken(99)).toBe('[CASE-99]');
  });
});
