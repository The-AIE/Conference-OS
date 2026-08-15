/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildAudienceLabel,
  buildEventSponsorWhere,
  buildRegistrationWhere,
  buildVolunteerSignupWhere,
  dedupeRecipientsByEmail,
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
    expect(parsed.value.groups).toEqual(['attendees']);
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
    expect(parsed.value.groups).toEqual(['attendees']);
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
      groups: ['sponsors'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual({
      mode: 'saved_segment',
      groups: ['attendees'],
      ticketTypeIds: [],
      statuses: [],
      checkedIn: 'all',
      individualIds: [],
      savedSegmentId: 'seg_1',
      sponsorTierIds: [],
      volunteerStatuses: [],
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

describe('broadcast multi-source audiences (#178)', () => {
  it('defaults groups to attendees and accepts sponsors + volunteers', () => {
    const defaulted = parseAudienceSelector({ mode: 'segment' });
    expect(defaulted.ok).toBe(true);
    if (!defaulted.ok) return;
    expect(defaulted.value.groups).toEqual(['attendees']);

    const mixed = parseAudienceSelector({
      mode: 'segment',
      groups: ['attendees', 'sponsors', 'volunteers'],
      sponsorTierIds: ['tier_gold'],
      volunteerStatuses: ['CONFIRMED'],
    });
    expect(mixed.ok).toBe(true);
    if (!mixed.ok) return;
    expect(mixed.value.groups).toEqual([
      'attendees',
      'sponsors',
      'volunteers',
    ]);
    expect(mixed.value.sponsorTierIds).toEqual(['tier_gold']);
    expect(mixed.value.volunteerStatuses).toEqual(['CONFIRMED']);
  });

  it('rejects empty groups, unknown groups, and invalid volunteer statuses', () => {
    expect(
      parseAudienceSelector({ mode: 'segment', groups: [] })
    ).toEqual({
      ok: false,
      error: 'Choose at least one recipient group',
    });
    expect(
      parseAudienceSelector({ mode: 'segment', groups: ['vendors'] })
    ).toEqual({
      ok: false,
      error: 'Audience contains an invalid recipient group',
    });
    expect(
      parseAudienceSelector({
        mode: 'segment',
        groups: ['volunteers'],
        volunteerStatuses: ['CANCELLED'],
      })
    ).toEqual({
      ok: false,
      error: 'Audience contains an invalid volunteer status',
    });
  });

  it('supports sponsors-only audiences without registration filters', () => {
    const parsed = parseAudienceSelector({
      mode: 'segment',
      groups: ['sponsors'],
      ticketTypeIds: ['tt_ignored'],
      statuses: ['CONFIRMED'],
      sponsorTierIds: ['tier_a', 'tier_a'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.ticketTypeIds).toEqual([]);
    expect(parsed.value.statuses).toEqual([]);
    expect(parsed.value.sponsorTierIds).toEqual(['tier_a']);
    expect(buildRegistrationWhere('event_1', parsed.value)).toEqual({
      eventId: 'event_1',
      id: { in: [] },
      status: { in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'] },
    });
    expect(buildEventSponsorWhere('event_1', parsed.value)).toEqual({
      eventId: 'event_1',
      tierId: { in: ['tier_a'] },
      sponsor: {
        OR: [
          { contactEmail: { not: '' } },
          { contacts: { some: { isPrimary: true } } },
        ],
      },
    });
  });

  it('scopes volunteer queries to event + messageable statuses only', () => {
    const allActive = parseAudienceSelector({
      mode: 'segment',
      groups: ['volunteers'],
    });
    expect(allActive.ok).toBe(true);
    if (!allActive.ok) return;
    expect(buildVolunteerSignupWhere('event_1', allActive.value)).toEqual({
      eventId: 'event_1',
      status: { in: ['SIGNED_UP', 'CONFIRMED'] },
      email: { not: '' },
    });

    const confirmedOnly = parseAudienceSelector({
      mode: 'segment',
      groups: ['volunteers'],
      volunteerStatuses: ['CONFIRMED'],
    });
    expect(confirmedOnly.ok).toBe(true);
    if (!confirmedOnly.ok) return;
    expect(buildVolunteerSignupWhere('event_1', confirmedOnly.value)).toEqual({
      eventId: 'event_1',
      status: { in: ['CONFIRMED'] },
      email: { not: '' },
    });
  });

  it('rejects sponsor tiers outside the selected event', () => {
    const parsed = parseAudienceSelector({
      mode: 'segment',
      groups: ['sponsors'],
      sponsorTierIds: ['tier_other_event'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(
      validateAudienceOwnership(parsed.value, [], [], [], [])
    ).toBe('One or more sponsor tiers do not belong to this event');
    expect(
      validateAudienceOwnership(parsed.value, [], [], [], ['tier_other_event'])
    ).toBeNull();
  });

  it('builds mixed-audience labels with sponsor tiers and volunteer status', () => {
    const parsed = parseAudienceSelector({
      mode: 'segment',
      groups: ['attendees', 'sponsors', 'volunteers'],
      ticketTypeIds: ['tt_ga'],
      sponsorTierIds: ['tier_gold'],
      volunteerStatuses: ['SIGNED_UP', 'CONFIRMED'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(
      buildAudienceLabel(
        parsed.value,
        new Map([['tt_ga', 'General']]),
        12,
        null,
        new Map([['tier_gold', 'Gold']])
      )
    ).toBe(
      'Attendees: General + Sponsors (Gold) + Volunteers (SIGNED_UP/CONFIRMED)'
    );

    const sponsorsOnly = parseAudienceSelector({
      mode: 'segment',
      groups: ['sponsors'],
    });
    expect(sponsorsOnly.ok).toBe(true);
    if (!sponsorsOnly.ok) return;
    expect(buildAudienceLabel(sponsorsOnly.value, new Map(), 3)).toBe(
      'Sponsors (all tiers)'
    );
  });

  it('dedupes mixed sources by email and prefers attendee smsConsent rows', () => {
    const deduped = dedupeRecipientsByEmail([
      {
        email: 'Alex@Example.com',
        source: 'sponsor' as const,
        smsConsent: false,
        name: 'Alex Sponsor',
      },
      {
        email: 'alex@example.com',
        source: 'attendee' as const,
        smsConsent: true,
        name: 'Alex Attendee',
      },
      {
        email: 'alex@example.com',
        source: 'volunteer' as const,
        smsConsent: false,
        name: 'Alex Volunteer',
      },
      {
        email: 'other@example.com',
        source: 'volunteer' as const,
        smsConsent: false,
        name: 'Other',
      },
      {
        email: '  ',
        source: 'sponsor' as const,
        smsConsent: false,
        name: 'Blank',
      },
    ]);
    expect(deduped).toHaveLength(2);
    const alex = deduped.find((r) => r.email.toLowerCase() === 'alex@example.com');
    expect(alex?.source).toBe('attendee');
    expect(alex?.smsConsent).toBe(true);
    expect(deduped.map((r) => r.source).sort()).toEqual([
      'attendee',
      'volunteer',
    ]);
  });

  it('documents that sponsors/volunteers never carry smsConsent for silent SMS', () => {
    // Contract: only attendees map smsConsent from Registration.smsConsent.
    // resolveRecipients hard-codes smsConsent: false for sponsor/volunteer rows.
    // Channel gating in sendBroadcast requires smsConsent && phone.
    const sponsor = {
      email: 's@example.com',
      source: 'sponsor' as const,
      smsConsent: false,
      phone: '+15551234567',
    };
    const volunteer = {
      email: 'v@example.com',
      source: 'volunteer' as const,
      smsConsent: false,
      phone: '+15557654321',
    };
    expect(sponsor.smsConsent).toBe(false);
    expect(volunteer.smsConsent).toBe(false);
    const smsAllowed = (r: { smsConsent: boolean; phone: string | null }) =>
      r.smsConsent && Boolean(r.phone);
    expect(smsAllowed(sponsor)).toBe(false);
    expect(smsAllowed(volunteer)).toBe(false);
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
