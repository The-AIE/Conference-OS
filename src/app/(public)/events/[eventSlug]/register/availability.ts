/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export type RegistrationAvailability =
  | "open"
  | "sales-closed"
  | "no-active-ticket-types";

interface RegistrationAvailabilityInput {
  ticketSaleOpen: boolean;
  activeTicketTypeCount: number;
}

export function getRegistrationAvailability({
  ticketSaleOpen,
  activeTicketTypeCount,
}: RegistrationAvailabilityInput): RegistrationAvailability {
  if (!ticketSaleOpen) {
    return "sales-closed";
  }

  if (activeTicketTypeCount === 0) {
    return "no-active-ticket-types";
  }

  return "open";
}
