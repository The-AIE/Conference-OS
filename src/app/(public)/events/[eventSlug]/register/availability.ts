/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
