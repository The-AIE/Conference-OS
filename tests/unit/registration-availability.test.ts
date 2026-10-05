/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { getRegistrationAvailability } from '../../src/app/(public)/events/[eventSlug]/register/availability';

describe('getRegistrationAvailability', () => {
  it('opens registration when sales are enabled and an active ticket exists', () => {
    expect(
      getRegistrationAvailability({
        ticketSaleOpen: true,
        activeTicketTypeCount: 1,
      })
    ).toBe('open');
  });

  it('reports a closed state instead of a 404 when sales are disabled', () => {
    expect(
      getRegistrationAvailability({
        ticketSaleOpen: false,
        activeTicketTypeCount: 3,
      })
    ).toBe('sales-closed');
  });

  it('reports an unavailable state instead of a 404 when no active tickets exist', () => {
    expect(
      getRegistrationAvailability({
        ticketSaleOpen: true,
        activeTicketTypeCount: 0,
      })
    ).toBe('no-active-ticket-types');
  });
});
