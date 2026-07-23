/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildInviteClaimPath,
  buildInviteClaimUrl,
  computeInviteFunnel,
  decideInviteSend,
  filterNewInvitees,
  hashInviteClaimToken,
  inviteClaimUnavailableReason,
  isInviteClaimTokenShape,
  isInviteeEligibleForSend,
  isValidInviteEmail,
  issueInviteClaimToken,
  normalizeInviteEmail,
  parseInviteeCsv,
} from '@/lib/invite-lists';
import { evaluateCanSend } from '@/lib/comm-preferences';

describe('parseInviteeCsv — dedupe by email', () => {
  it('parses email,name columns and dedupes case-insensitively', () => {
    const csv = [
      'email,name',
      'Alice@Example.com,Alice A',
      'bob@example.com,Bob B',
      'alice@example.com,Alice Duplicate',
      'invalid-email,Nope',
      'carol@example.com,',
    ].join('\n');

    const result = parseInviteeCsv(csv);
    expect(result.rows).toEqual([
      { email: 'alice@example.com', name: 'Alice A' },
      { email: 'bob@example.com', name: 'Bob B' },
      { email: 'carol@example.com', name: null },
    ]);
    expect(result.skippedDuplicate).toBe(1);
    expect(result.skippedInvalid).toBe(1);
    expect(result.totalParsed).toBe(5);
  });

  it('handles quoted CSV fields and headerless email-first rows', () => {
    const csv = [
      'email,name',
      '"quoted@example.com","Quoted, Name"',
      'plain@example.com,Plain',
    ].join('\n');
    const result = parseInviteeCsv(csv);
    expect(result.rows).toEqual([
      { email: 'quoted@example.com', name: 'Quoted, Name' },
      { email: 'plain@example.com', name: 'Plain' },
    ]);
  });

  it('filterNewInvitees skips emails already on the list', () => {
    const { toAdd, alreadyOnList } = filterNewInvitees(
      ['bob@example.com'],
      [
        { email: 'alice@example.com', name: 'A' },
        { email: 'Bob@Example.com', name: 'B' },
      ]
    );
    expect(toAdd).toEqual([{ email: 'alice@example.com', name: 'A' }]);
    expect(alreadyOnList).toBe(1);
  });
});

describe('claim token hash / expiry / single-use + suppressed rejection', () => {
  it('issues base64url token, stores only sha256 hash', () => {
    const issued = issueInviteClaimToken({
      now: new Date('2026-01-01T00:00:00Z'),
      ttlMs: 60_000,
    });
    expect(isInviteClaimTokenShape(issued.token)).toBe(true);
    expect(issued.tokenHash).toBe(hashInviteClaimToken(issued.token));
    expect(issued.tokenHash).not.toContain(issued.token);
    expect(issued.expiresAt.toISOString()).toBe('2026-01-01T00:01:00.000Z');
  });

  it('rejects wrong event, expired, registered (single-use), and suppressed', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const base = {
      claimTokenHash: 'abc',
      claimTokenExpiresAt: new Date('2026-07-01T00:00:00Z'),
      eventSlug: 'ai-space-jam',
      expectedEventSlug: 'ai-space-jam',
      suppressed: false,
      status: 'INVITED',
      now,
    };

    expect(inviteClaimUnavailableReason(base)).toBeNull();

    expect(
      inviteClaimUnavailableReason({
        ...base,
        expectedEventSlug: 'other-event',
      })
    ).toMatch(/not valid for this event/i);

    expect(
      inviteClaimUnavailableReason({
        ...base,
        claimTokenExpiresAt: new Date('2026-05-01T00:00:00Z'),
      })
    ).toMatch(/expired/i);

    expect(
      inviteClaimUnavailableReason({
        ...base,
        status: 'REGISTERED',
        registrationId: 'reg_1',
      })
    ).toMatch(/already been used/i);

    expect(
      inviteClaimUnavailableReason({
        ...base,
        suppressed: true,
      })
    ).toMatch(/no longer available/i);

    expect(
      inviteClaimUnavailableReason({
        ...base,
        status: 'SUPPRESSED',
      })
    ).toMatch(/no longer available/i);

    expect(
      inviteClaimUnavailableReason({
        ...base,
        claimTokenHash: null,
      })
    ).toMatch(/invalid/i);
  });

  it('buildInviteClaimPath uses /invite/ segment', () => {
    expect(buildInviteClaimPath('evt', 'tok')).toBe('/events/evt/invite/tok');
    expect(buildInviteClaimUrl('evt', 'tok', 'https://app.example')).toBe(
      'https://app.example/events/evt/invite/tok'
    );
  });
});

describe('funnel counts invited / opened / registered', () => {
  it('computes funnel progression correctly', () => {
    const counts = computeInviteFunnel([
      // pending send
      { status: 'INVITED', suppressed: false, invitedAt: null },
      // sent, not opened
      {
        status: 'INVITED',
        suppressed: false,
        invitedAt: '2026-01-01',
      },
      // opened
      {
        status: 'OPENED',
        suppressed: false,
        invitedAt: '2026-01-01',
        openedAt: '2026-01-02',
      },
      // registered (counts as opened + invited)
      {
        status: 'REGISTERED',
        suppressed: false,
        invitedAt: '2026-01-01',
        openedAt: '2026-01-02',
        registeredAt: '2026-01-03',
        registrationId: 'r1',
      },
      // suppressed never sent
      { status: 'SUPPRESSED', suppressed: true },
    ]);

    expect(counts.total).toBe(5);
    expect(counts.pendingSend).toBe(1);
    expect(counts.invited).toBe(3); // sent + opened + registered
    expect(counts.opened).toBe(2); // opened + registered
    expect(counts.registered).toBe(1);
    expect(counts.suppressed).toBe(1);
  });

  it('registrationId alone counts as registered', () => {
    const counts = computeInviteFunnel([
      {
        status: 'OPENED',
        registrationId: 'r2',
        invitedAt: '2026-01-01',
      },
    ]);
    expect(counts.registered).toBe(1);
    expect(counts.opened).toBe(1);
    expect(counts.invited).toBe(1);
  });
});

describe('suppression respects CommPreference opt-out', () => {
  it('decideInviteSend suppresses when email is in optedOut set', () => {
    const optedOut = new Set(['optout@example.com']);

    expect(
      decideInviteSend({
        email: 'ok@example.com',
        suppressed: false,
        status: 'INVITED',
        invitedAt: null,
        claimTokenHash: null,
        optedOutEmails: optedOut,
      })
    ).toEqual({ action: 'send' });

    expect(
      decideInviteSend({
        email: 'OptOut@Example.com',
        suppressed: false,
        status: 'INVITED',
        invitedAt: null,
        claimTokenHash: null,
        optedOutEmails: optedOut,
      })
    ).toEqual({ action: 'suppress', reason: 'opted_out' });

    expect(
      decideInviteSend({
        email: 'ok@example.com',
        suppressed: false,
        status: 'INVITED',
        invitedAt: new Date(),
        claimTokenHash: 'hash',
        optedOutEmails: optedOut,
      })
    ).toEqual({ action: 'skip', reason: 'already_invited' });

    expect(
      decideInviteSend({
        email: 'ok@example.com',
        suppressed: true,
        status: 'SUPPRESSED',
        invitedAt: null,
        claimTokenHash: null,
        optedOutEmails: optedOut,
      })
    ).toEqual({ action: 'suppress', reason: 'already_suppressed' });
  });

  it('evaluateCanSend matches marketing/event_updates opt-out semantics', () => {
    // CommPreference #50: missing row = opted in; optedIn=false blocks non-transactional
    expect(evaluateCanSend('event_updates', null)).toBe(true);
    expect(evaluateCanSend('event_updates', true)).toBe(true);
    expect(evaluateCanSend('event_updates', false)).toBe(false);
    expect(evaluateCanSend('marketing', false)).toBe(false);
    expect(evaluateCanSend('transactional', false)).toBe(true);
  });

  it('isInviteeEligibleForSend gates batch selection', () => {
    expect(
      isInviteeEligibleForSend({
        suppressed: false,
        status: 'INVITED',
        invitedAt: null,
      })
    ).toBe(true);
    expect(
      isInviteeEligibleForSend({
        suppressed: true,
        status: 'INVITED',
      })
    ).toBe(false);
    expect(
      isInviteeEligibleForSend({
        suppressed: false,
        status: 'INVITED',
        invitedAt: new Date(),
      })
    ).toBe(false);
  });

  it('normalizes emails for matching', () => {
    expect(normalizeInviteEmail('  Foo@Bar.COM ')).toBe('foo@bar.com');
    expect(isValidInviteEmail('not-an-email')).toBe(false);
  });
});
