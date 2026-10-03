/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  auditFingerprint,
  escapeEmailHtml,
  hashTransferToken,
  isTransferDeadlineOpen,
  isTransferTokenShape,
  isTransferTokenUnexpired,
  issueTransferToken,
  TRANSFER_LINK_LIFETIME_MS,
  transferUnavailableReason,
  validateTransferIdentity,
} from '@/lib/ticket-transfer';

const PERSON_EMAIL_SHA256 =
  '542d240129883c019e106e3b1b2d3f3cb3537c43c425364de8e951d5a3083345';

describe('ticket transfer security rules', () => {
  const now = new Date('2027-03-01T12:00:00.000Z');

  it('issues opaque tokens, stores deterministic hashes, and caps expiry at cutoff', () => {
    const cutoff = new Date(now.getTime() + 60 * 60 * 1000);
    const issued = issueTransferToken(cutoff, now);
    const second = issueTransferToken(cutoff, now);
    const tokens = new Set(
      Array.from({ length: 8 }, () => issueTransferToken(cutoff, now).token),
    );

    expect(isTransferTokenShape(issued.token)).toBe(true);
    expect(issued.token).not.toBe('A'.repeat(43));
    expect(issued.token).not.toBe(second.token);
    expect(tokens.size).toBe(8);
    expect(issued.tokenHash).toBe(hashTransferToken(issued.token));
    expect(issued.tokenHash).toBe(
      createHash('sha256').update(issued.token).digest('hex'),
    );
    expect(issued.tokenHash).not.toContain(issued.token);
    expect(issued.expiresAt).toEqual(cutoff);
    expect(isTransferTokenShape('A'.repeat(42))).toBe(false);
    expect(isTransferTokenShape('A'.repeat(44))).toBe(false);
    expect(isTransferTokenShape(`${'A'.repeat(43)} `)).toBe(false);
    expect(isTransferTokenShape(` ${'A'.repeat(43)}`)).toBe(false);
    expect(isTransferTokenShape(`${'A'.repeat(42)}+`)).toBe(false);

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
        firstName: 'Grace',
        lastName: 'Hopper',
        email: 'not-an-email',
      }).error,
    ).toMatch(/valid attendee/);
    expect(
      validateTransferIdentity({
        firstName: 'x'.repeat(101),
        lastName: 'Hopper',
        email: 'grace@example.com',
      }).error,
    ).toMatch(/valid attendee/);
    expect(
      validateTransferIdentity({
        firstName: 'Grace',
        lastName: 'x'.repeat(101),
        email: 'grace@example.com',
      }).error,
    ).toMatch(/valid attendee/);
    expect(
      validateTransferIdentity({
        firstName: 'Grace',
        lastName: 'Hopper',
        email: `${'a'.repeat(316)}@b.co`,
      }).error,
    ).toMatch(/valid attendee/);
    expect(
      validateTransferIdentity({
        firstName: 'G'.repeat(100),
        lastName: 'H'.repeat(100),
        email: `${'a'.repeat(315)}@b.co`,
      }).value,
    ).toEqual({
      firstName: 'G'.repeat(100),
      lastName: 'H'.repeat(100),
      email: `${'a'.repeat(315)}@b.co`,
    });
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
    expect(
      transferUnavailableReason({
        ...available,
        status: 'CONFIRMED',
        checkInAt: now,
      }),
    ).toMatch(/Checked-in/);
  });

  it('hashes audit PII and escapes email HTML', () => {
    expect(auditFingerprint(' Person@Example.com ')).toBe(PERSON_EMAIL_SHA256);
    expect(auditFingerprint('person@example.com')).toBe(PERSON_EMAIL_SHA256);
    expect(auditFingerprint('other@example.com')).not.toBe(PERSON_EMAIL_SHA256);
    expect(auditFingerprint('person@example.com')).not.toBe(
      'person@example.com'.split('').reverse().join(''),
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
    expect(isTransferDeadlineOpen(cutoffAt, cutoffAt)).toBe(true);
    expect(
      transferUnavailableReason({
        ...base,
        cutoffAt,
        now: new Date(cutoffAt.getTime() + 1),
      })
    ).toBe('The ticket transfer deadline has passed');
  });

  it('keeps a token issued at the cutoff live at that instant and dead one ms later', () => {
    const cutoffAt = new Date('2026-03-21T03:59:59.999Z');
    const issued = issueTransferToken(cutoffAt, cutoffAt);
    // issueTransferToken caps expiresAt at the cutoff. Exclusive consumers
    // (`expiresAt <= now`) then reject the link they just issued.
    expect(issued.expiresAt).toEqual(cutoffAt);
    expect(isTransferTokenUnexpired(issued.expiresAt, cutoffAt)).toBe(true);
    expect(
      isTransferTokenUnexpired(issued.expiresAt, new Date(cutoffAt.getTime() + 1)),
    ).toBe(false);
    expect(isTransferTokenUnexpired(null, cutoffAt)).toBe(false);
  });

  it('uses the shared inclusive predicate at every cutoff and token-expiry site', () => {
    const cutoffAt = new Date('2026-03-21T03:59:59.999Z');
    const afterCutoff = new Date(cutoffAt.getTime() + 1);
    const confirmation = readFileSync(
      'src/app/(public)/events/[eventSlug]/confirmation/page.tsx',
      'utf8',
    );
    const windowBody = confirmation.match(
      /function transferWindowIsOpen\(cutoff: Date, now = new Date\(\)\): boolean \{\s*return ([^;]+);/,
    );
    expect(windowBody?.[1]).toBeTruthy();
    const confirmationWindow = (cutoff: Date, now: Date) =>
      Boolean(
        runInNewContext(`(${windowBody![1]})`, {
          isTransferDeadlineOpen,
          cutoff,
          now,
        }),
      );
    expect(confirmationWindow(cutoffAt, cutoffAt)).toBe(true);
    expect(confirmationWindow(cutoffAt, afterCutoff)).toBe(false);

    const actions = readFileSync(
      'src/app/(public)/events/[eventSlug]/register/transfer/actions.ts',
      'utf8',
    );
    expect(actions).toContain('isTransferTokenUnexpired');
    expect(actions).toContain('transferTokenExpiresAt: { gte: now }');
    expect(actions).not.toMatch(
      /transferTokenExpiresAt\.getTime\(\)\s*<=\s*now\.getTime\(\)/,
    );

    const landing = readFileSync(
      'src/app/(public)/events/[eventSlug]/register/transfer/[token]/page.tsx',
      'utf8',
    );
    expect(landing).toContain('isTransferTokenUnexpired');
    expect(landing).not.toMatch(
      /transferTokenExpiresAt\.getTime\(\)\s*<=\s*now\.getTime\(\)/,
    );
  });
});
