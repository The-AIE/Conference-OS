/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { makeDef, MAX_SEGMENT_SAMPLE, type ToolDescriptor } from './_shared';
import { whoami, getEventInfo, listSessions, listSpeakers, getRegistrationStatus, searchFaq, getVenueInfo, listSponsors, listSavedSegments, evaluateSavedSegment, listTracks } from './handlers';

export const MCP_READ_TOOLS: ToolDescriptor[] = [
  // ── read ──
  {
    tier: "read",
    write: false,
    handler: whoami,
    def: makeDef(
      "whoami",
      "Returns who you are signed in as and when this connection expires",
      { type: "object", properties: {} },
      "Returns the caller's principal type, role, event scope, scopes, and expiry (expiresAt, secondsRemaining). API keys and OAuth sign-ins report their expiry; Clerk sessions report none. Never returns secrets.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: getEventInfo,
    def: makeDef(
      "get_event_info",
      "Returns event details including name, dates, venue, format, and status",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Returns the event record: id, name, slug, description, start/end dates, status, format, capacity, website, and social handles. Errors if the event is missing.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSessions,
    def: makeDef(
      "list_sessions",
      "Returns the event schedule with sessions, times, speakers, and rooms",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          trackId: { type: "string", description: "Optional track ID to filter by" },
          date: { type: "string", description: "Optional ISO date to filter by day" },
        },
        required: ["eventId"],
      },
      "Lists published sessions for the event (title, description, speaker, times, type, room, track). Optional trackId and ISO date filters narrow the set. Ordered by start time.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSpeakers,
    def: makeDef(
      "list_speakers",
      "Returns speaker information from confirmed CFP submissions and sessions",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Derives a deduplicated speaker list from published sessions with a speaker name: bio, photo, social links, and the sessions each person is on.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: getRegistrationStatus,
    def: makeDef(
      "get_registration_status",
      "Check if an email is registered for an event and their status",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          email: { type: "string", description: "Attendee email address" },
        },
        required: ["eventId", "email"],
      },
      "Looks up a registration by event + email. Returns registered=false or status, name, ticket type, check-in, and registeredAt.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: searchFaq,
    def: makeDef(
      "search_faq",
      "Search event FAQ items by keyword",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          query: { type: "string", description: "Search query" },
        },
        required: ["eventId"],
      },
      "Returns published FAQ items matching the query (question/answer contains, case-insensitive). Empty query returns all published FAQs for the event.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: getVenueInfo,
    def: makeDef(
      "get_venue_info",
      "Returns venue details including address, rooms, and logistics",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Returns the event venue: address, map, parking, accessibility, wifi, emergency contact, floor plan, and active rooms.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSponsors,
    def: makeDef(
      "list_sponsors",
      "Returns event sponsors ordered by tier",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Lists event sponsors ordered by tier display order: company name, website, logo, description, and tier name.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSavedSegments,
    def: makeDef(
      "list_saved_segments",
      "List SavedSegment definitions for an event (id, name, updatedAt)",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
        },
        required: ["eventId"],
      },
      "Returns organizer-defined SavedSegments for the event: id, name, updatedAt (no full filter dump). Read-only; event-scoped API keys cannot list other events' segments.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: evaluateSavedSegment,
    def: makeDef(
      "evaluate_saved_segment",
      "Count (and optionally sample) registrations matching a SavedSegment or an inline dry-run definition",
      {
        type: "object",
        properties: {
          eventId: {
            type: "string",
            description:
              "Event ID (required for inline definition; optional when segmentId is provided)",
          },
          segmentId: {
            type: "string",
            description: "SavedSegment id to evaluate",
          },
          definition: {
            type: "object",
            description:
              "Optional inline filter tree for dry-run (same shape as SavedSegment.definition). Requires eventId.",
          },
          sampleSize: {
            type: "number",
            description: `Bounded sample of matching registration id/email (0–${MAX_SEGMENT_SAMPLE}; default ${MAX_SEGMENT_SAMPLE})`,
          },
        },
      },
      "Evaluates a segment via compileSegmentFilter / buildSegmentRegistrationWhere only (no parallel query language). Returns match count always, plus a bounded sample (≤50) of {id, email}. Accepts segmentId or inline definition+eventId. Event-scoped keys cannot evaluate other events' segments.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listTracks,
    def: makeDef(
      "list_tracks",
      "Returns the event's tracks with their public presentation fields (icon, order, listed, marketing description)",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Lists every Track row for the event, listed or not: id, name, icon token, orderIndex, listed, marketingDescription. Ordered like the homepage TRACKS section (orderIndex, then name, then id). Event-scoped keys only see their own event.",
      "read",
      false
    ),
  },

];
