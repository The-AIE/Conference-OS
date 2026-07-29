/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildReplyAllRecipients,
  collectParticipantCandidates,
} from '@/lib/support/participants-core';

describe('collectParticipantCandidates (#892)', () => {
  it('captures From/To/Cc humans, excludes queue inbound and automation', () => {
    const candidates = collectParticipantCandidates({
      from: 'Sponsor Contact <sponsor@acme.com>',
      to: ['sponsors@support.example.com', 'Alex <alex@acme.com>'],
      cc: ['blake@acme.com', 'noreply@mailer.com'],
      excludeEmails: ['sponsors@support.example.com'],
    });
    const emails = candidates.map((c) => c.email).sort();
    expect(emails).toEqual([
      'alex@acme.com',
      'blake@acme.com',
      'sponsor@acme.com',
    ]);
    expect(candidates.find((c) => c.email === 'blake@acme.com')?.source).toBe(
      'CC',
    );
    expect(
      candidates.find((c) => c.email === 'sponsor@acme.com')?.source,
    ).toBe('TO');
  });

  it('never includes automation local-parts', () => {
    const candidates = collectParticipantCandidates({
      from: 'mailer-daemon@host.example',
      to: ['bounce@example.com'],
      cc: ['human@example.com'],
    });
    expect(candidates.map((c) => c.email)).toEqual(['human@example.com']);
  });
});

describe('buildReplyAllRecipients (#892)', () => {
  it('reply-all puts requester on To and others on Cc', () => {
    expect(
      buildReplyAllRecipients({
        requesterEmail: 'sponsor@acme.com',
        participants: [
          { email: 'sponsor@acme.com' },
          { email: 'blake@acme.com' },
          { email: 'alex@acme.com' },
        ],
        replyAll: true,
      }),
    ).toEqual({
      to: ['sponsor@acme.com'],
      cc: ['blake@acme.com', 'alex@acme.com'],
    });
  });

  it('reply-only-requester leaves Cc empty', () => {
    expect(
      buildReplyAllRecipients({
        requesterEmail: 'sponsor@acme.com',
        participants: [
          { email: 'sponsor@acme.com' },
          { email: 'blake@acme.com' },
        ],
        replyAll: false,
      }),
    ).toEqual({ to: ['sponsor@acme.com'], cc: [] });
  });
});
