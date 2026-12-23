/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import type { Event } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { render, screen } from '../helpers/component-render';
const m = vi.hoisted(() => ({ save: vi.fn(), error: vi.fn(), success: vi.fn(), capture: vi.fn() }));
vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => ({ updateEventDetails: m.save }));
vi.mock('@/app/(admin)/organizer/events/[slug]/settings/sections/event-image-upload', () => ({ EventImageUploadButton: () => null }));
vi.mock('@/lib/client-errors', () => ({ captureClientError: m.capture }));
vi.mock('sonner', () => ({ toast: { error: m.error, success: m.success } }));
import EventDetailsSection from '@/app/(admin)/organizer/events/[slug]/settings/sections/event-details';
it('shows the fixed retryable conflict without a success toast or client exception report', async () => {
  m.save.mockResolvedValue({ ok: false, code: 'ERR_API_006', status: 409, message: 'Request conflicts with current resource state' });
  const event = { id: 'event', name: 'Fixture', slug: 'fixture', startDate: new Date('2027-01-01'), endDate: new Date('2027-01-02'), status: 'DRAFT', eventFormat: 'IN_PERSON', eventType: 'CONFERENCE', timezone: 'UTC' } as Event;
  render(createElement(EventDetailsSection, { event }));
  fireEvent.submit(screen.getByRole('button', { name: /save/i }).closest('form')!);
  await waitFor(() => expect(m.error).toHaveBeenCalledExactlyOnceWith('Request conflicts with current resource state'));
  expect(m.success).not.toHaveBeenCalled(); expect(m.capture).not.toHaveBeenCalled();
  expect(m.save).toHaveBeenCalledTimes(1);
});
