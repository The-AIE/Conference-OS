/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  auditFingerprint,
  escapeEmailHtml,
  hashTransferToken,
  isTransferTokenShape,
  issueTransferToken,
  TRANSFER_LINK_LIFETIME_MS,
  transferUnavailableReason,
  validateTransferIdentity,
} from '@/lib/ticket-transfer';

describe('ticket transfer security rules', () => {
  const now = new Date('2027-03-01T12:00:00.000Z');

  it('issues opaque tokens, stores deterministic hashes, and caps expiry at cutoff', () => {
    const cutoff = new Date(now.getTime() + 60 * 60 * 1000);
    const issued = issueTransferToken(cutoff, now);

    expect(isTransferTokenShape(issued.token)).toBe(true);
    expect(issued.tokenHash).toBe(hashTransferToken(issued.token));
    expect(issued.tokenHash).not.toContain(issued.token);
    expect(issued.expiresAt).toEqual(cutoff);

    const longCutoff = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    expect(issueTransferToken(longCutoff, now).expiresAt.getTime()).toBe(
      now.getTime() + TRANSFER_LINK_LIFETIME_MS,
    );
  });

  it('normalizes a valid identity and rejects malformed or oversized input', () => {
    expect(
      validateTransferIdentity({
        firstName: '  Grace ',
        lastName: ' Hopper ',
        email: ' GRACE@EXAMPLE.COM ',
      }),
    ).toEqual({
      value: { firstName: 'Grace', lastName: 'Hopper', email: 'grace@example.com' },
    });
    expect(
      validateTransferIdentity({ firstName: '', lastName: 'Hopper', email: 'bad' }).error,
    ).toMatch(/valid attendee/);
    expect(
      validateTransferIdentity({
        firstName: 'x'.repeat(101),
        lastName: 'Hopper',
        email: 'grace@example.com',
      }).error,
    ).toMatch(/valid attendee/);
  });

  it('blocks disabled, expired, non-confirmed, and checked-in transfers', () => {
    const available = {
      transfersEnabled: true,
      cutoffAt: new Date(now.getTime() + 60_000),
      status: 'CONFIRMED',
      checkInAt: null,
      now,
    };
    expect(transferUnavailableReason(available)).toBeNull();
    expect(
      transferUnavailableReason({ ...available, transfersEnabled: false }),
    ).toMatch(/not enabled/);
    expect(
      transferUnavailableReason({ ...available, cutoffAt: new Date(now.getTime() - 1) }),
    ).toMatch(/deadline/);
    expect(
      transferUnavailableReason({ ...available, status: 'PENDING' }),
    ).toMatch(/confirmed/);
    expect(
      transferUnavailableReason({ ...available, status: 'CHECKED_IN' }),
    ).toMatch(/Checked-in/);
  });

  it('hashes audit PII and escapes email HTML', () => {
    expect(auditFingerprint(' Person@Example.com ')).toBe(
      auditFingerprint('person@example.com'),
    );
    expect(auditFingerprint('person@example.com')).not.toContain('person');
    expect(escapeEmailHtml(`<script>'"&</script>`)).toBe(
      '&lt;script&gt;&#039;&quot;&amp;&lt;/script&gt;',
    );
  });
});

describe('cutoff boundary is inclusive (#1129 follow-up)', () => {
  const base = {
    transfersEnabled: true,
    status: 'CONFIRMED',
    checkInAt: null,
  };

  it('treats the cutoff instant itself as still inside the window', () => {
    const cutoffAt = new Date('2026-03-21T03:59:59.999Z');
    // "through" the advertised date means the final millisecond counts.
    expect(
      transferUnavailableReason({ ...base, cutoffAt, now: cutoffAt })
    ).toBeNull();
    expect(
      transferUnavailableReason({
        ...base,
        cutoffAt,
        now: new Date(cutoffAt.getTime() + 1),
      })
    ).toBe('The ticket transfer deadline has passed');
  });
});
