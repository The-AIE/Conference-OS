/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
