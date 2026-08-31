/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { decideMessageIdDedupe } from '@/lib/support/dedupe';
import {
  emailDomain,
  extractMessageIdsFromHeader,
  inboundRoutingAddresses,
  normalizeAddressList,
  normalizeEmail,
  normalizeMessageId,
  parseFromHeader,
} from '@/lib/support/parse';
import {
  matchQueueByInboundAddress,
  ruleMatches,
  selectRoutingQueue,
} from '@/lib/support/routing';
import {
  clampInboundText,
  MAX_INBOUND_HTML_LENGTH,
  sanitizeInboundEmailHtml,
} from '@/lib/support/sanitize';
import {
  collectThreadMessageIds,
  extractCaseNumberFromSubject,
  formatCaseSubjectToken,
  shouldReopenOnInboundReply,
} from '@/lib/support/thread';
import { DEFAULT_SUPPORT_QUEUES } from '@/lib/support/defaults';

describe('support parse helpers', () => {
  it('parses From display names and bare emails', () => {
    expect(parseFromHeader('Ada Lovelace <Ada@Example.COM>')).toEqual({
      email: 'ada@example.com',
      name: 'Ada Lovelace',
    });
    expect(parseFromHeader('solo@host.test')).toEqual({
      email: 'solo@host.test',
      name: null,
    });
  });

  it('normalizes Message-ID with and without angle brackets', () => {
    expect(normalizeMessageId('<ABC@mail.example>')).toBe('abc@mail.example');
    expect(normalizeMessageId('ABC@mail.example')).toBe('abc@mail.example');
    expect(normalizeMessageId('  ')).toBeNull();
  });

  it('extracts multiple ids from References', () => {
    expect(
      extractMessageIdsFromHeader('<a@x> <b@y> <C@Z>')
    ).toEqual(['a@x', 'b@y', 'c@z']);
  });

  it('normalizes address lists and domains', () => {
    expect(
      normalizeAddressList(['Bob <Bob@Host.COM>', 'bob@host.com', 'bad'])
    ).toEqual(['bob@host.com']);
    expect(emailDomain('User@Sub.Example.ORG')).toBe('sub.example.org');
  });

  it('inbound routing addresses use To + received_for and have no CC input', () => {
    expect(
      inboundRoutingAddresses({
        to: ['sponsors@support.example.com'],
        received_for: ['ata-sponsors@support.example.com'],
      }),
    ).toEqual([
      'sponsors@support.example.com',
      'ata-sponsors@support.example.com',
    ]);
    expect(
      inboundRoutingAddresses({
        to: ['sponsors@support.example.com'],
        received_for: undefined,
      }),
    ).toEqual(['sponsors@support.example.com']);
  });

  it('#924 normalizeEmail rejects CR/LF, commas, and multi-@ syntax', () => {
    expect(normalizeEmail('ada@example.com')).toBe('ada@example.com');
    expect(normalizeEmail('  Ada@Example.COM  ')).toBe('ada@example.com');
    // Header injection (including CR/LF only at edges — before trim)
    expect(normalizeEmail('user@x.com\r\nBcc: evil@x.com')).toBeNull();
    expect(normalizeEmail('user@x.com\nevil@x.com')).toBeNull();
    expect(normalizeEmail('\r\nada@example.com')).toBeNull();
    expect(normalizeEmail('ada@example.com\n')).toBeNull();
    // Multi-address / second address via comma
    expect(normalizeEmail('a@b.com,c@d.com')).toBeNull();
    // More than one @
    expect(normalizeEmail('a@b@c.com')).toBeNull();
    expect(normalizeEmail('not-an-email')).toBeNull();
    expect(normalizeEmail('')).toBeNull();
  });

  it('#924 normalizeEmail requires bare local-part@domain.tld; rejects angle-brackets and bare-@', () => {
    // Angle-bracket / display-name forms must never pass normalizeEmail
    expect(normalizeEmail('Name <a@example.com>')).toBeNull();
    expect(normalizeEmail('<a@example.com>')).toBeNull();
    expect(normalizeEmail('Ada Lovelace <Ada@Example.COM>')).toBeNull();
    // Incomplete / bare-@ shapes
    expect(normalizeEmail('@')).toBeNull();
    expect(normalizeEmail('a@')).toBeNull();
    expect(normalizeEmail('@domain')).toBeNull();
    expect(normalizeEmail('@domain.com')).toBeNull();
    expect(normalizeEmail('a@b')).toBeNull(); // no domain dot
    // Still accepts real bare addresses
    expect(normalizeEmail('a@b.com')).toBe('a@b.com');
    expect(normalizeEmail('  User@Sub.Example.ORG  ')).toBe(
      'user@sub.example.org',
    );
  });
});

describe('message-id dedupe', () => {
  it('rejects missing ids', () => {
    expect(
      decideMessageIdDedupe({ rawMessageId: null, alreadyStored: false })
    ).toEqual({ action: 'reject', reason: 'missing_message_id' });
  });

  it('skips when already stored (webhook replay)', () => {
    expect(
      decideMessageIdDedupe({
        rawMessageId: '<dup@ex>',
        alreadyStored: true,
      })
    ).toEqual({ action: 'skip_duplicate', messageId: 'dup@ex' });
  });

  it('proceeds for new ids', () => {
    expect(
      decideMessageIdDedupe({
        rawMessageId: '<new@ex>',
        alreadyStored: false,
      })
    ).toEqual({ action: 'proceed', messageId: 'new@ex' });
  });
});

describe('thread match tokens', () => {
  it('extracts [CASE-nnn] from subject', () => {
    expect(extractCaseNumberFromSubject('Re: [CASE-42] Booth layout')).toBe(
      42
    );
    expect(extractCaseNumberFromSubject('[case - 7] hi')).toBe(7);
    expect(extractCaseNumberFromSubject('no token')).toBeNull();
    expect(formatCaseSubjectToken(9)).toBe('[CASE-9]');
  });

  it('collects In-Reply-To before References (newest first after IRT)', () => {
    expect(
      collectThreadMessageIds({
        inReplyTo: '<child@ex>',
        references: '<root@ex> <mid@ex>',
      })
    ).toEqual(['child@ex', 'mid@ex', 'root@ex']);
  });

  it('reopens RESOLVED only', () => {
    expect(shouldReopenOnInboundReply('RESOLVED')).toBe(true);
    expect(shouldReopenOnInboundReply('CLOSED')).toBe(false);
    expect(shouldReopenOnInboundReply('OPEN')).toBe(false);
  });
});

describe('queue routing', () => {
  const mail = {
    toAddresses: ['sponsors@support.example.com'],
    fromEmail: 'ceo@acme-corp.com',
    subject: 'Booth question about sponsorship',
  };

  it('matches to_address / from_domain / from_email / subject_keyword', () => {
    expect(
      ruleMatches(
        {
          id: '1',
          queueId: 'q-s',
          matchKind: 'TO_ADDRESS',
          matchValue: 'sponsors@support.example.com',
          priority: 10,
        },
        mail
      )
    ).toBe(true);

    expect(
      ruleMatches(
        {
          id: '2',
          queueId: 'q-s',
          matchKind: 'FROM_DOMAIN',
          matchValue: 'acme-corp.com',
          priority: 10,
        },
        mail
      )
    ).toBe(true);

    expect(
      ruleMatches(
        {
          id: '3',
          queueId: 'q-s',
          matchKind: 'FROM_EMAIL',
          matchValue: 'ceo@acme-corp.com',
          priority: 10,
        },
        mail
      )
    ).toBe(true);

    expect(
      ruleMatches(
        {
          id: '4',
          queueId: 'q-s',
          matchKind: 'SUBJECT_KEYWORD',
          matchValue: 'sponsorship',
          priority: 10,
        },
        mail
      )
    ).toBe(true);

    expect(
      ruleMatches(
        {
          id: '5',
          queueId: 'q-s',
          matchKind: 'SUBJECT_KEYWORD',
          matchValue: 'refund',
          priority: 10,
        },
        mail
      )
    ).toBe(false);
  });

  it('selects lowest priority rule then falls back to General', () => {
    const decision = selectRoutingQueue(
      [
        {
          id: 'late',
          queueId: 'q-tickets',
          matchKind: 'SUBJECT_KEYWORD',
          matchValue: 'sponsorship',
          priority: 50,
        },
        {
          id: 'early',
          queueId: 'q-sponsors',
          matchKind: 'FROM_DOMAIN',
          matchValue: 'acme-corp.com',
          priority: 10,
        },
      ],
      mail,
      'q-general'
    );
    expect(decision).toEqual({
      kind: 'rule',
      queueId: 'q-sponsors',
      ruleId: 'early',
    });

    expect(
      selectRoutingQueue(
        [
          {
            id: 'miss',
            queueId: 'q-x',
            matchKind: 'FROM_EMAIL',
            matchValue: 'nobody@nowhere.test',
            priority: 1,
          },
        ],
        mail,
        'q-general'
      )
    ).toEqual({ kind: 'fallback', queueId: 'q-general' });
  });

  it('matches queue by inboundAddress', () => {
    expect(
      matchQueueByInboundAddress(
        [
          {
            id: 'q1',
            eventId: 'e1',
            inboundAddress: 'General@Support.Example.COM',
          },
          {
            id: 'q2',
            eventId: 'e2',
            inboundAddress: 'sponsors@support.example.com',
          },
        ],
        ['Sponsors@Support.Example.COM']
      )
    ).toEqual({ id: 'q2', eventId: 'e2' });
  });

  it('ships the five default queue definitions including General fallback', () => {
    expect(DEFAULT_SUPPORT_QUEUES.map((q) => q.slug)).toEqual([
      'sponsors',
      'tickets',
      'partners',
      'general',
      'speakers',
    ]);
    expect(DEFAULT_SUPPORT_QUEUES.filter((q) => q.isDefault)).toHaveLength(1);
    expect(DEFAULT_SUPPORT_QUEUES.find((q) => q.isDefault)?.slug).toBe(
      'general'
    );
  });

  it('#1601 Sponsors queue defaults to HIGH priority; every other queue is unset', () => {
    expect(
      DEFAULT_SUPPORT_QUEUES.find((q) => q.slug === 'sponsors')
        ?.defaultPriority
    ).toBe('HIGH');
    for (const q of DEFAULT_SUPPORT_QUEUES) {
      if (q.slug === 'sponsors') continue;
      expect(q.defaultPriority).toBeUndefined();
    }
  });
});

describe('inbound HTML sanitization (security boundary)', () => {
  it('strips script, event handlers, and javascript: URLs', () => {
    const dirty =
      '<p onclick="alert(1)">Hello <script>alert(2)</script>' +
      '<a href="javascript:alert(3)">x</a>' +
      '<img src=x onerror=alert(4)>' +
      '<svg><script>alert(5)</script></svg></p>';
    const clean = sanitizeInboundEmailHtml(dirty);
    expect(clean.toLowerCase()).not.toContain('script');
    expect(clean.toLowerCase()).not.toContain('onclick');
    expect(clean.toLowerCase()).not.toContain('javascript:');
    expect(clean.toLowerCase()).not.toContain('onerror');
    expect(clean.toLowerCase()).not.toContain('<svg');
    expect(clean).toContain('Hello');
  });

  it('keeps safe links with rel=noopener', () => {
    const clean = sanitizeInboundEmailHtml(
      '<p><a href="https://example.com/help">Help</a></p>'
    );
    expect(clean).toContain('href="https://example.com/help"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain('target="_blank"');
  });

  it('bounds oversized HTML and empty input', () => {
    expect(sanitizeInboundEmailHtml('')).toBe('');
    expect(sanitizeInboundEmailHtml(null)).toBe('');
    const huge = `<p>${'a'.repeat(MAX_INBOUND_HTML_LENGTH + 50)}</p>`;
    const clean = sanitizeInboundEmailHtml(huge);
    expect(clean.length).toBeLessThan(huge.length);
  });

  it('clamps plain text body', () => {
    expect(clampInboundText('  hi  \n')).toBe('  hi');
    expect(clampInboundText(null)).toBeNull();
  });
});
