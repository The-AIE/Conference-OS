/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  VIRTUAL_LINK_ONLY_FEATURE,
  isEventClosedForPublic,
  isVirtualLinkOnlyMode,
  isVirtualSessionPast,
  resolveVirtualLinkOnlyCta,
  resolveVirtualLinkOnlyHref,
} from '../../src/lib/virtual-link-only';
import { FEATURE_FLAGS } from '../../src/lib/event-features';

describe('virtual link-only mode (#786)', () => {
  it('defaults to link-only when features are missing or empty', () => {
    expect(isVirtualLinkOnlyMode(null)).toBe(true);
    expect(isVirtualLinkOnlyMode(undefined)).toBe(true);
    expect(isVirtualLinkOnlyMode({})).toBe(true);
    expect(isVirtualLinkOnlyMode({ features: null })).toBe(true);
    expect(isVirtualLinkOnlyMode({ features: {} })).toBe(true);
  });

  it('treats explicit virtual_link_only true as on', () => {
    expect(
      isVirtualLinkOnlyMode({
        features: { [VIRTUAL_LINK_ONLY_FEATURE]: true },
      })
    ).toBe(true);
  });

  it('opts out of link-only only when the flag is explicitly false', () => {
    expect(
      isVirtualLinkOnlyMode({
        features: { [VIRTUAL_LINK_ONLY_FEATURE]: false },
      })
    ).toBe(false);
  });

  it('registers virtual_link_only on the known feature flag list', () => {
    expect(FEATURE_FLAGS).toContain('virtual_link_only');
  });

  it('detects closed events by COMPLETED / CANCELLED or past endDate (#745)', () => {
    const now = new Date('2026-07-26T12:00:00.000Z');
    expect(
      isEventClosedForPublic({ status: 'COMPLETED', endDate: '2026-12-01' }, now)
    ).toBe(true);
    expect(
      isEventClosedForPublic({ status: 'CANCELLED', endDate: '2026-12-01' }, now)
    ).toBe(true);
    expect(
      isEventClosedForPublic(
        { status: 'PUBLISHED', endDate: '2026-07-01T00:00:00.000Z' },
        now
      )
    ).toBe(true);
    expect(
      isEventClosedForPublic(
        { status: 'PUBLISHED', endDate: '2026-08-01T00:00:00.000Z' },
        now
      )
    ).toBe(false);
  });

  it('detects past sessions by ENDED status or endTime', () => {
    const now = new Date('2026-07-26T12:00:00.000Z');
    expect(isVirtualSessionPast({ status: 'ENDED' }, now)).toBe(true);
    expect(
      isVirtualSessionPast(
        { status: 'SCHEDULED', endTime: '2026-07-26T11:00:00.000Z' },
        now
      )
    ).toBe(true);
    expect(
      isVirtualSessionPast(
        { status: 'SCHEDULED', endTime: '2026-07-26T13:00:00.000Z' },
        now
      )
    ).toBe(false);
  });

  it('prefers registration URL for the public link-only href', () => {
    expect(
      resolveVirtualLinkOnlyHref({
        provider: 'WEBINARJAM',
        registrationUrl: 'https://example.com/register',
        joinUrl: 'https://example.com/join',
      })
    ).toBe('https://example.com/register');

    expect(
      resolveVirtualLinkOnlyHref({
        provider: 'ZOOM',
        registrationUrl: null,
        joinUrl: 'https://zoom.us/j/1',
      })
    ).toBe('https://zoom.us/j/1');
  });

  it('returns a single register CTA for an upcoming session with a registration URL', () => {
    const cta = resolveVirtualLinkOnlyCta({
      now: new Date('2026-07-20T12:00:00.000Z'),
      event: { status: 'PUBLISHED', endDate: '2026-08-01T00:00:00.000Z' },
      session: {
        provider: 'BEEHIIV',
        status: 'SCHEDULED',
        registrationUrl: 'https://beehiiv.com/webinar/page',
        joinUrl: 'https://beehiiv.com/webinar/live',
        startTime: '2026-07-25T15:00:00.000Z',
        endTime: '2026-07-25T16:00:00.000Z',
      },
    });
    expect(cta.kind).toBe('register');
    expect(cta.href).toBe('https://beehiiv.com/webinar/page');
    expect(cta.external).toBe(true);
    expect(cta.label).toMatch(/Register/i);
  });

  it('swaps the CTA to the recording when the session has ended', () => {
    const cta = resolveVirtualLinkOnlyCta({
      now: new Date('2026-07-26T18:00:00.000Z'),
      event: { status: 'PUBLISHED', endDate: '2026-08-01T00:00:00.000Z' },
      session: {
        provider: 'WEBINARJAM',
        status: 'ENDED',
        registrationUrl: 'https://example.com/register',
        recordingUrl: 'https://example.com/recording',
        startTime: '2026-07-26T15:00:00.000Z',
        endTime: '2026-07-26T16:00:00.000Z',
      },
    });
    expect(cta.kind).toBe('recording');
    expect(cta.href).toBe('https://example.com/recording');
    expect(cta.label).toMatch(/recording/i);
  });

  it('uses recording when the event is closed even if status is still SCHEDULED', () => {
    const cta = resolveVirtualLinkOnlyCta({
      now: new Date('2026-07-26T18:00:00.000Z'),
      event: { status: 'COMPLETED', endDate: '2026-07-20T00:00:00.000Z' },
      session: {
        provider: 'ZOOM',
        status: 'SCHEDULED',
        joinUrl: 'https://zoom.us/j/1',
        recordingUrl: 'https://example.com/rec',
        startTime: '2026-07-19T15:00:00.000Z',
        endTime: '2026-07-19T16:00:00.000Z',
      },
    });
    expect(cta.kind).toBe('recording');
    expect(cta.href).toBe('https://example.com/rec');
  });

  it('shows event ended without a register CTA when closed and no recording', () => {
    const cta = resolveVirtualLinkOnlyCta({
      now: new Date('2026-07-26T18:00:00.000Z'),
      event: { status: 'COMPLETED', endDate: '2026-07-20T00:00:00.000Z' },
      session: {
        provider: 'ZOOM',
        status: 'SCHEDULED',
        joinUrl: 'https://zoom.us/j/1',
        recordingUrl: null,
        // Session end still in the future relative to a long-running webinar edge case:
        // event closed wins and must not advertise open registration.
        startTime: '2026-07-27T15:00:00.000Z',
        endTime: '2026-07-27T16:00:00.000Z',
      },
    });
    expect(cta.kind).toBe('event_closed');
    expect(cta.href).toBeNull();
    expect(cta.external).toBe(false);
  });

  it('returns cancelled without an external CTA', () => {
    const cta = resolveVirtualLinkOnlyCta({
      now: new Date('2026-07-20T12:00:00.000Z'),
      event: { status: 'PUBLISHED', endDate: '2026-08-01' },
      session: {
        provider: 'ZOOM',
        status: 'CANCELLED',
        joinUrl: 'https://zoom.us/j/1',
        startTime: '2026-07-25T15:00:00.000Z',
        endTime: '2026-07-25T16:00:00.000Z',
      },
    });
    expect(cta.kind).toBe('cancelled');
    expect(cta.href).toBeNull();
  });

  it('prefers join when live and join differs from registration', () => {
    const cta = resolveVirtualLinkOnlyCta({
      now: new Date('2026-07-25T15:30:00.000Z'),
      event: { status: 'PUBLISHED', endDate: '2026-08-01' },
      session: {
        provider: 'WEBINARJAM',
        status: 'LIVE',
        registrationUrl: 'https://example.com/register',
        joinUrl: 'https://example.com/live-room',
        startTime: '2026-07-25T15:00:00.000Z',
        endTime: '2026-07-25T16:00:00.000Z',
      },
    });
    expect(cta.kind).toBe('join');
    expect(cta.href).toBe('https://example.com/live-room');
  });
});
