/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * EventBrite REST API v3 shapes used by the #1142 bulk attendee loader.
 *
 * These mirror EventBrite's documented public response fields (platform API
 * docs). The loader is built and tested against fixtures of this shape —
 * no live API key is required in CI or agent environments.
 *
 * @see https://www.eventbrite.com/platform/api
 */

export interface EventbritePagination {
  object_count: number;
  page_number: number;
  page_size: number;
  page_count: number;
  has_more_items: boolean;
  continuation?: string;
}

export interface EventbriteMoney {
  currency: string;
  /** Integer minor units (cents). */
  value: number;
  major_value?: string;
  display?: string;
}

export interface EventbriteEvent {
  id: string;
  name: { text: string | null; html?: string | null };
  start?: { utc?: string; local?: string; timezone?: string };
  end?: { utc?: string; local?: string; timezone?: string };
  status?: string;
  url?: string;
  organization_id?: string;
}

export interface EventbriteAttendeeProfile {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  name?: string | null;
  company?: string | null;
  job_title?: string | null;
  cell_phone?: string | null;
  addresses?: Record<string, unknown>;
}

export interface EventbriteAnswer {
  question_id?: string;
  question?: string;
  type?: string;
  answer?: string | string[] | boolean | number | null;
}

export interface EventbriteBarcode {
  barcode?: string;
  status?: string;
  checkin_type?: number;
  created?: string;
  changed?: string;
  checkin_method?: string;
}

export interface EventbriteAttendee {
  id: string;
  created?: string;
  changed?: string;
  ticket_class_id?: string | null;
  ticket_class_name?: string | null;
  profile?: EventbriteAttendeeProfile | null;
  answers?: EventbriteAnswer[] | null;
  barcodes?: EventbriteBarcode[] | null;
  checked_in?: boolean;
  cancelled?: boolean;
  refunded?: boolean;
  status?: string;
  order_id?: string | null;
  costs?: {
    base_price?: EventbriteMoney;
    gross?: EventbriteMoney;
    eventbrite_fee?: EventbriteMoney;
    payment_fee?: EventbriteMoney;
    tax?: EventbriteMoney;
  } | null;
}

export interface EventbriteOrder {
  id: string;
  created?: string;
  changed?: string;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  status?: string | null;
  event_id?: string | null;
  costs?: {
    gross?: EventbriteMoney;
    base_price?: EventbriteMoney;
    eventbrite_fee?: EventbriteMoney;
    payment_fee?: EventbriteMoney;
    tax?: EventbriteMoney;
  } | null;
}

export interface EventbriteEventsPage {
  events: EventbriteEvent[];
  pagination: EventbritePagination;
}

export interface EventbriteAttendeesPage {
  attendees: EventbriteAttendee[];
  pagination: EventbritePagination;
}

/** Normalized registration draft ready for dry-run print or DB write. */
export interface NormalizedEventbriteAttendee {
  eventbriteAttendeeId: string;
  eventbriteOrderId: string | null;
  eventbriteBarcode: string | null;
  eventbriteTicketClassId: string | null;
  ticketClassName: string | null;
  email: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  phone: string | null;
  checkedIn: boolean;
  checkInAt: Date | null;
  cancelled: boolean;
  refunded: boolean;
  /** Gross paid amount in minor units (cents), if present. */
  paidAmountCents: number | null;
  answers: NormalizedAnswer[];
}

export interface NormalizedAnswer {
  questionLabel: string;
  questionId: string | null;
  value: string | string[] | boolean | number | null;
}

export type DedupeReason =
  | "eventbriteAttendeeId"
  | "email+event"
  | null;

export interface DedupeDecision {
  /** Skip creating a new registration (already present). */
  skip: boolean;
  reason: DedupeReason;
  existingRegistrationId?: string;
}

export interface ImportAction {
  kind: "create" | "skip" | "error";
  attendee: NormalizedEventbriteAttendee;
  reason?: string;
  existingRegistrationId?: string;
  ticketTypeId?: string;
}

export interface ImportSummary {
  created: number;
  skipped: number;
  errors: number;
  dryRun: boolean;
  actions: ImportAction[];
}
