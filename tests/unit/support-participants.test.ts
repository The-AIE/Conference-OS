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

  it('#924 skips capture when RFC 3834 auto-generated headers present', () => {
    const withAutoSubmitted = collectParticipantCandidates({
      from: 'Person <person@acme.com>',
      to: ['sponsors@support.example.com'],
      cc: ['other@acme.com'],
      excludeEmails: ['sponsors@support.example.com'],
      headers: { autoSubmitted: 'auto-replied' },
    });
    expect(withAutoSubmitted).toEqual([]);

    const withPrecedence = collectParticipantCandidates({
      from: 'person@acme.com',
      to: ['a@acme.com'],
      headers: { precedence: 'bulk' },
    });
    expect(withPrecedence).toEqual([]);

    const withListId = collectParticipantCandidates({
      from: 'person@acme.com',
      cc: ['other@acme.com'],
      headers: { listId: '<list.example.com>' },
    });
    expect(withListId).toEqual([]);

    const humanMail = collectParticipantCandidates({
      from: 'person@acme.com',
      to: ['other@acme.com'],
      headers: { autoSubmitted: 'no' },
    });
    expect(humanMail.map((c) => c.email).sort()).toEqual([
      'other@acme.com',
      'person@acme.com',
    ]);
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

  it('#924 re-filters queue inbounds and automation addresses at send time', () => {
    expect(
      buildReplyAllRecipients({
        requesterEmail: 'sponsor@acme.com',
        participants: [
          { email: 'sponsor@acme.com' },
          { email: 'blake@acme.com' },
          { email: 'sponsors@support.example.com' }, // stale queue inbound
          { email: 'noreply@vendor.com' }, // automation
          { email: 'support@event.example.com' }, // event support mailbox
        ],
        replyAll: true,
        excludeEmails: [
          'sponsors@support.example.com',
          'tickets@support.example.com',
          'support@event.example.com',
        ],
      }),
    ).toEqual({
      to: ['sponsor@acme.com'],
      cc: ['blake@acme.com'],
    });
  });

  it('#924 drops automation even when excludeEmails is empty', () => {
    expect(
      buildReplyAllRecipients({
        requesterEmail: 'sponsor@acme.com',
        participants: [
          { email: 'mailer-daemon@host.example' },
          { email: 'blake@acme.com' },
        ],
        replyAll: true,
      }),
    ).toEqual({
      to: ['sponsor@acme.com'],
      cc: ['blake@acme.com'],
    });
  });

  it('#924 excludes To/requester when it is a queue inbound address', () => {
    // Spoofed/misrouted fromEmail equal to the queue inbound — must not To it,
    // reply-all or not.
    expect(
      buildReplyAllRecipients({
        requesterEmail: 'sponsors@support.example.com',
        participants: [
          { email: 'sponsors@support.example.com' },
          { email: 'blake@acme.com' },
        ],
        replyAll: true,
        excludeEmails: ['sponsors@support.example.com'],
      }),
    ).toEqual({
      to: [],
      cc: ['blake@acme.com'],
    });

    expect(
      buildReplyAllRecipients({
        requesterEmail: 'sponsors@support.example.com',
        participants: [{ email: 'blake@acme.com' }],
        replyAll: false,
        excludeEmails: ['sponsors@support.example.com'],
      }),
    ).toEqual({ to: [], cc: [] });
  });

  it('#924 excludes To/requester when it is an automation sender', () => {
    expect(
      buildReplyAllRecipients({
        requesterEmail: 'noreply@vendor.com',
        participants: [
          { email: 'noreply@vendor.com' },
          { email: 'blake@acme.com' },
        ],
        replyAll: true,
      }),
    ).toEqual({
      to: [],
      cc: ['blake@acme.com'],
    });
  });
});
