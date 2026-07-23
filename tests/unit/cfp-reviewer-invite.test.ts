/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildCfpReviewerClaimPath,
  buildCfpReviewerClaimUrl,
  buildCfpReviewerInviteEmailHtml,
  buildCfpReviewerInviteEmailText,
  CFP_REVIEWER_INVITE_TTL_MS,
  CFP_REVIEWER_SESSION_TTL_MS,
  cfpReviewerInviteUnavailableReason,
  externalReviewerClerkId,
  issueCfpReviewerInviteToken,
  issueCfpReviewerSessionToken,
  verifyCfpReviewerInviteToken,
  verifyCfpReviewerSessionToken,
} from '../../src/lib/cfp-reviewer-invite';

const testEnv = {
  CFP_REVIEWER_INVITE_SECRET: 'unit-test-secret-for-hmac',
};

describe('HMAC invite token mint / verify', () => {
  it('issues body.sig token verifiable with same secret', () => {
    const now = new Date('2026-07-23T12:00:00.000Z');
    const issued = issueCfpReviewerInviteToken(
      {
        reviewerId: 'cr_1',
        eventId: 'event_1',
        jti: 'jti_fixed',
        now,
      },
      testEnv
    );

    expect(issued.token).toContain('.');
    expect(issued.jti).toBe('jti_fixed');
    expect(issued.expiresAt.getTime()).toBe(
      now.getTime() + CFP_REVIEWER_INVITE_TTL_MS
    );

    const parsed = verifyCfpReviewerInviteToken(issued.token, testEnv, now);
    expect(parsed).toEqual({
      rid: 'cr_1',
      eid: 'event_1',
      jti: 'jti_fixed',
      iat: now.getTime(),
      kind: 'invite',
    });
  });

  it('rejects tampered signature', () => {
    const issued = issueCfpReviewerInviteToken(
      { reviewerId: 'cr_1', eventId: 'event_1' },
      testEnv
    );
    expect(
      verifyCfpReviewerInviteToken(issued.token + 'x', testEnv)
    ).toBeNull();
    const [body] = issued.token.split('.');
    expect(verifyCfpReviewerInviteToken(`${body}.deadbeef`, testEnv)).toBeNull();
  });

  it('rejects wrong secret', () => {
    const issued = issueCfpReviewerInviteToken(
      { reviewerId: 'cr_1', eventId: 'event_1' },
      testEnv
    );
    expect(
      verifyCfpReviewerInviteToken(issued.token, {
        CFP_REVIEWER_INVITE_SECRET: 'other-secret',
      })
    ).toBeNull();
  });

  it('rejects expired tokens (TTL)', () => {
    const issuedAt = new Date('2026-07-01T00:00:00.000Z');
    const issued = issueCfpReviewerInviteToken(
      {
        reviewerId: 'cr_1',
        eventId: 'event_1',
        now: issuedAt,
      },
      testEnv
    );
    const later = new Date(
      issuedAt.getTime() + CFP_REVIEWER_INVITE_TTL_MS + 1
    );
    expect(verifyCfpReviewerInviteToken(issued.token, testEnv, later)).toBeNull();
  });

  it('rejects invite token used as session', () => {
    const issued = issueCfpReviewerInviteToken(
      { reviewerId: 'cr_1', eventId: 'event_1' },
      testEnv
    );
    expect(verifyCfpReviewerSessionToken(issued.token, testEnv)).toBeNull();
  });
});

describe('HMAC session token mint / verify', () => {
  it('issues and verifies session tokens', () => {
    const now = new Date('2026-07-23T12:00:00.000Z');
    const issued = issueCfpReviewerSessionToken(
      {
        reviewerId: 'cr_1',
        eventId: 'event_1',
        jti: 'sess_jti',
        now,
      },
      testEnv
    );
    const parsed = verifyCfpReviewerSessionToken(issued.token, testEnv, now);
    expect(parsed).toEqual({
      rid: 'cr_1',
      eid: 'event_1',
      jti: 'sess_jti',
      iat: now.getTime(),
      kind: 'session',
    });
    expect(issued.expiresAt.getTime()).toBe(
      now.getTime() + CFP_REVIEWER_SESSION_TTL_MS
    );
  });

  it('rejects expired session tokens', () => {
    const issuedAt = new Date('2026-07-01T00:00:00.000Z');
    const issued = issueCfpReviewerSessionToken(
      { reviewerId: 'cr_1', eventId: 'event_1', now: issuedAt },
      testEnv
    );
    const later = new Date(
      issuedAt.getTime() + CFP_REVIEWER_SESSION_TTL_MS + 1
    );
    expect(
      verifyCfpReviewerSessionToken(issued.token, testEnv, later)
    ).toBeNull();
  });
});

describe('single-use / revoke helpers', () => {
  const base = {
    status: 'INVITED',
    inviteTokenJti: 'jti_abc',
    inviteTokenExpiresAt: new Date('2026-08-01T00:00:00.000Z'),
    inviteTokenUsedAt: null as Date | null,
    eventId: 'event_1',
    expectedEventId: 'event_1',
    payloadJti: 'jti_abc',
    now: new Date('2026-07-23T00:00:00.000Z'),
  };

  it('returns null when claimable', () => {
    expect(cfpReviewerInviteUnavailableReason(base)).toBeNull();
  });

  it('blocks already-used tokens (single-use)', () => {
    expect(
      cfpReviewerInviteUnavailableReason({
        ...base,
        inviteTokenUsedAt: new Date('2026-07-22T00:00:00.000Z'),
        inviteTokenJti: null,
      })
    ).toMatch(/already been used/i);
  });

  it('blocks missing jti (revoked / consumed)', () => {
    expect(
      cfpReviewerInviteUnavailableReason({ ...base, inviteTokenJti: null })
    ).toMatch(/no longer valid/i);
  });

  it('blocks REMOVED status', () => {
    expect(
      cfpReviewerInviteUnavailableReason({ ...base, status: 'REMOVED' })
    ).toMatch(/revoked/i);
  });

  it('blocks expired tokens', () => {
    expect(
      cfpReviewerInviteUnavailableReason({
        ...base,
        now: new Date('2026-09-01T00:00:00.000Z'),
      })
    ).toMatch(/expired/i);
  });

  it('blocks jti mismatch (re-invite invalidated prior link)', () => {
    expect(
      cfpReviewerInviteUnavailableReason({
        ...base,
        payloadJti: 'old_jti',
      })
    ).toMatch(/replaced|invalid/i);
  });

  it('blocks event id mismatch', () => {
    expect(
      cfpReviewerInviteUnavailableReason({
        ...base,
        expectedEventId: 'other',
      })
    ).toMatch(/invalid/i);
  });
});

describe('claim paths and email', () => {
  it('builds claim path and URL', () => {
    const token = 'body.sig';
    expect(buildCfpReviewerClaimPath('cosmic-2027', token)).toBe(
      `/events/cosmic-2027/reviewer-invite/${encodeURIComponent(token)}`
    );
    expect(
      buildCfpReviewerClaimUrl('cosmic-2027', token, 'https://app.example')
    ).toBe(
      `https://app.example/events/cosmic-2027/reviewer-invite/${encodeURIComponent(token)}`
    );
  });

  it('builds email with event name and CTA', () => {
    const html = buildCfpReviewerInviteEmailHtml({
      eventName: 'Cosmic <Conf>',
      reviewerName: 'Ada',
      organizerName: 'Mark',
      claimUrl: 'https://app.example/events/x/reviewer-invite/t',
    });
    expect(html).toContain('Hi Ada,');
    expect(html).toContain('Cosmic &lt;Conf&gt;');
    expect(html).toContain('Mark invited you');
    expect(html).toContain('https://app.example/events/x/reviewer-invite/t');

    const text = buildCfpReviewerInviteEmailText({
      eventName: 'Cosmic Conf',
      reviewerName: null,
      organizerName: null,
      claimUrl: 'https://app.example/claim',
    });
    expect(text).toContain('Hello,');
    expect(text).toContain('https://app.example/claim');
  });

  it('externalReviewerClerkId is deterministic', () => {
    expect(externalReviewerClerkId('cr_1')).toBe('cfp_ext_cr_1');
  });
});
