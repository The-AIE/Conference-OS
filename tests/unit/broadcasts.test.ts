/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildAudienceLabel,
  buildRegistrationWhere,
  formatSmsMessage,
  parseAudienceSelector,
  summarizeDeliveryOutcomes,
  toEmailHtml,
  toSmsText,
  validateAudienceOwnership,
} from '@/lib/broadcasts';

describe('broadcast audience safety', () => {
  it('rejects forged statuses and malformed selector lists', () => {
    expect(
      parseAudienceSelector({
        mode: 'segment',
        statuses: ['CANCELLED'],
      })
    ).toEqual({
      ok: false,
      error: 'Audience contains an invalid registration status',
    });
    expect(
      parseAudienceSelector({ mode: 'individual', individualIds: 'reg_1' })
    ).toEqual({
      ok: false,
      error: 'Audience filters must be lists of IDs or statuses',
    });
  });

  it('deduplicates explicit IDs and always scopes queries to the event', () => {
    const parsed = parseAudienceSelector({
      mode: 'individual',
      individualIds: ['reg_1', 'reg_1', 'reg_2'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.value.individualIds).toEqual(['reg_1', 'reg_2']);
    expect(buildRegistrationWhere('event_1', parsed.value)).toEqual({
      eventId: 'event_1',
      id: { in: ['reg_1', 'reg_2'] },
      status: { in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'] },
    });
  });

  it('excludes unclaimed group reservations from default segments', () => {
    const parsed = parseAudienceSelector({ mode: 'segment' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(buildRegistrationWhere('event_1', parsed.value).status).toEqual({
      in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'],
    });
  });

  it('rejects ticket classes and attendees outside the selected event', () => {
    const segment = parseAudienceSelector({
      mode: 'segment',
      ticketTypeIds: ['ticket_other_event'],
    });
    expect(segment.ok).toBe(true);
    if (!segment.ok) return;
    expect(validateAudienceOwnership(segment.value, [], [])).toBe(
      'One or more ticket classes do not belong to this event'
    );

    const individual = parseAudienceSelector({
      mode: 'individual',
      individualIds: ['registration_other_event'],
    });
    expect(individual.ok).toBe(true);
    if (!individual.ok) return;
    expect(validateAudienceOwnership(individual.value, [], [])).toBe(
      'One or more attendees do not belong to this event'
    );
  });

  it('builds the stored audience label from server-owned ticket names', () => {
    const parsed = parseAudienceSelector({
      mode: 'segment',
      ticketTypeIds: ['ticket_vendor'],
      statuses: ['CONFIRMED'],
      checkedIn: 'not_checked_in',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(
      buildAudienceLabel(
        parsed.value,
        new Map([['ticket_vendor', 'Vendors']]),
        10
      )
    ).toBe('Vendors · CONFIRMED · not checked in');
  });

  it('accepts a saved segment id and rejects segments outside the event', () => {
    expect(parseAudienceSelector({ mode: 'saved_segment' })).toEqual({
      ok: false,
      error: 'Choose a saved segment',
    });

    const parsed = parseAudienceSelector({
      mode: 'saved_segment',
      savedSegmentId: 'seg_1',
      // Ad-hoc filters must be ignored for saved-segment mode
      ticketTypeIds: ['tt_other'],
      individualIds: ['reg_other'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual({
      mode: 'saved_segment',
      ticketTypeIds: [],
      statuses: [],
      checkedIn: 'all',
      individualIds: [],
      savedSegmentId: 'seg_1',
    });
    expect(validateAudienceOwnership(parsed.value, [], [], [])).toBe(
      'The selected saved segment does not belong to this event'
    );
    expect(
      validateAudienceOwnership(parsed.value, [], [], ['seg_1'])
    ).toBeNull();
    expect(
      buildAudienceLabel(parsed.value, new Map(), 42, 'VIP checked-in')
    ).toBe('Segment: VIP checked-in (42)');
  });
});

describe('broadcast content and delivery accounting', () => {
  it('escapes plain text email bodies and derives safe SMS text', () => {
    expect(toEmailHtml('Hello <Mark>\nWelcome')).toContain(
      'Hello &lt;Mark&gt;<br />Welcome'
    );
    expect(toSmsText('<p>Hello <strong>Mark</strong></p>')).toBe('Hello Mark');
    expect(formatSmsMessage('AI Expo', 'Doors open at 8.')).toBe(
      'AI Expo: Doors open at 8.\nReply STOP to unsubscribe.'
    );
  });

  it('counts delivery attempts by channel and marks partial sends', () => {
    expect(
      summarizeDeliveryOutcomes([
        { channel: 'EMAIL', success: true },
        { channel: 'EMAIL', success: false },
        { channel: 'SMS', success: true },
      ])
    ).toEqual({ emailSent: 1, smsSent: 1, failed: 1, status: 'PARTIAL' });

    expect(
      summarizeDeliveryOutcomes([{ channel: 'SMS', success: false }])
    ).toEqual({ emailSent: 0, smsSent: 0, failed: 1, status: 'FAILED' });
  });
});
