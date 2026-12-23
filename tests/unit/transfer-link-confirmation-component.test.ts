/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import RequestTransferLink from '@/app/(public)/events/[eventSlug]/confirmation/request-transfer-link';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/app/(public)/events/[eventSlug]/register/transfer/actions', () => ({
  requestTicketTransferLink: request,
}));

beforeEach(() => {
  request.mockReset().mockResolvedValue({ data: {
    message: 'If this ticket is eligible, a transfer link will be sent to its current attendee email.',
  } });
});

it('forwards confirmation proof when the attendee requests a transfer link (#527)', async () => {
  render(createElement(RequestTransferLink, {
    eventSlug: 'summit', registrationId: 'reg_attendee', cutoffLabel: 'December 20',
    confirmationToken: 'opaque-confirmation-proof',
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Email my transfer link' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith({
    eventSlug: 'summit', registrationId: 'reg_attendee', confirmationToken: 'opaque-confirmation-proof',
  }));
  expect(await screen.findByRole('status')).toHaveProperty('textContent',
    'If this ticket is eligible, a transfer link will be sent to its current attendee email.');
});
