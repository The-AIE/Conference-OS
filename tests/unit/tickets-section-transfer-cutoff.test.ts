/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event, TicketType } from '@prisma/client';
import { refundTransferDeadlineInstant } from '@/lib/ticket-refund-deadline';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/client-errors', () => ({
  captureClientError: vi.fn(),
}));

vi.mock(
  '@/app/(admin)/organizer/events/[slug]/settings/actions',
  () => ({
    createTicketType: vi.fn(),
    deleteTicketType: vi.fn(),
    updateEventTicketConfig: vi.fn(),
  })
);

import TicketsSection from '@/app/(admin)/organizer/events/[slug]/settings/sections/tickets';

function eventFixture(overrides: Partial<Event> = {}): Event & {
  ticketTypes: TicketType[];
} {
  return {
    id: 'event-1',
    slug: 'all-things-ai-2026',
    name: 'All Things AI 2026',
    description: null,
    startDate: new Date('2026-09-15T16:00:00.000Z'),
    endDate: new Date('2026-09-16T22:00:00.000Z'),
    venueId: null,
    bannerUrl: null,
    logoUrl: null,
    websiteUrl: null,
    xHandle: null,
    linkedinUrl: null,
    hashtag: null,
    status: 'PUBLISHED',
    scheduleStatus: 'DRAFT',
    schedulePublishedAt: null,
    timezone: 'America/Los_Angeles',
    totalCapacity: 500,
    agentEnabled: false,
    agentName: 'Aiden',
    agentContext: null,
    agentGreeting: null,
    agentAvatarUrl: null,
    supportEmail: null,
    espProvider: null,
    espListId: null,
    espEnabled: false,
    cfpOpen: false,
    cfpCloseDate: null,
    scholarshipOpen: false,
    scholarshipDenialDiscountPercent: null,
    ticketSaleOpen: true,
    externalTicketUrl: null,
    ticketTransfersEnabled: true,
    ticketTransferCutoffAt: new Date('2026-01-01T00:00:00.000Z'),
    codeOfConduct: null,
    refundPolicy: null,
    privacyPolicy: null,
    termsOfService: null,
    photoPolicy: null,
    accessibilityPolicy: null,
    eventFormat: 'IN_PERSON',
    eventType: 'CONFERENCE',
    reviewIcon: null,
    themePrimaryColor: null,
    themeAccentColor: null,
    themeDarkBg: null,
    themeFont: null,
    themeButtonStyle: null,
    gaMeasurementId: null,
    metaPixelId: null,
    linkedinPartnerId: null,
    customHeadScripts: null,
    ticketTypes: [],
    ...overrides,
  } as Event & { ticketTypes: TicketType[] };
}

describe('TicketsSection transfer cutoff (#1399)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('displays refundTransferDeadlineInstant in the event timezone, not UTC', () => {
    const startDate = new Date('2026-09-15T16:00:00.000Z');
    const timezone = 'America/Los_Angeles';
    const enforced = refundTransferDeadlineInstant(startDate, timezone);
    expect(enforced).not.toBeNull();

    act(() => {
      root.render(
        createElement(TicketsSection, {
          event: eventFixture({ startDate, timezone }),
        })
      );
    });

    const displayed = container.querySelector(
      '[data-testid="ticket-transfer-cutoff"]'
    );
    expect(displayed).not.toBeNull();
    const text = displayed?.textContent ?? '';

    const eventLocalDate = new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: timezone,
    }).format(enforced!);
    const eventLocalLabel = new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timezone,
      timeZoneName: 'short',
    }).format(enforced!);
    const utcDate = new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(enforced!);

    expect(eventLocalDate).toBe('September 8, 2026');
    expect(utcDate).toBe('September 9, 2026');
    expect(text).toContain(eventLocalLabel);
    expect(text).toContain(timezone);
    expect(text).not.toContain(utcDate);
    expect(container.querySelector('input#ticketTransferCutoff')).toBeNull();
    expect(
      container.querySelector('input[type="datetime-local"]#ticketTransferCutoff')
    ).toBeNull();
  });
});
