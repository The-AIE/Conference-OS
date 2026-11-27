/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { canUseSiteContentTool, isDeniedMcpTool, MCP_SCOPE_HOMEPAGE_WRITE, roleCanReach, type McpAuthContext } from "../mcp-acl";
import { MCP_CRM_TOOLS } from "../mcp-crm";
import { MCP_EXPENSE_TOOLS } from "../mcp-expenses";
import { MCP_POLICY_TOOLS } from "../mcp-policies";
import { MCP_KARMA_TOOLS } from "../mcp-karma";
import { MCP_DESIGN_TOOLS } from "../mcp-design";
import { MCP_INSTALL_TOOLS } from "../mcp-install-updates";
import { MCP_SITE_FOOTER_TOOLS } from "./site-footer";
import { MCP_SITE_ANNOUNCEMENT_TOOLS } from "./site-announcement";
import { TRACK_ICON_TOKENS } from "../../components/homepage/track-icon-tokens";
import { CFP_STATUSES, EVENT_STATUSES, SESSION_TYPES, makeDef, MAX_SEGMENT_SAMPLE, type McpToolDefinition, type ToolDescriptor } from "./_shared";
import { whoami, getEventInfo, listSessions, listSpeakers, getRegistrationStatus, searchFaq, getVenueInfo, listSponsors, listSavedSegments, evaluateSavedSegment, updateSpeaker, listCfpSubmissions, setCfpStatus, updateEvent, createSession, updateSession, listTracks, updateTrack, upsertFaq, updateEventPageConfigTool, updateEventTravelContentTool, listAllEvents, createEvent, createApiKeyTool, updateOrganizationHomepageTool, addHomepageSectionTool, setHomepageOrderTool, updateHomepageSectionConfigTool } from "./handlers";
import { uploadEventImageTool } from "./upload-event-image";
import { MCP_SESSION_SPEAKER_TOOLS } from "./session-speaker-tools";

const REGISTRY: ToolDescriptor[] = [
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

  // ── speaker admin ──
  {
    tier: "speaker",
    write: true,
    handler: updateSpeaker,
    def: makeDef(
      "update_speaker",
      "Update speaker fields on a session (name, title, company, bio, photo, socials). Requires Speaker Administrator.",
      {
        type: "object",
        properties: {
          sessionId: { type: "string", description: "The session ID whose speaker fields to update" },
          speakerName: { type: "string" },
          speakerTitle: { type: "string" },
          speakerCompany: { type: "string" },
          speakerBio: { type: "string" },
          speakerPhoto: { type: "string", description: "Photo URL" },
          speakerXHandle: { type: "string" },
          speakerLinkedin: { type: "string" },
        },
        required: ["sessionId"],
      },
      "Patches speaker fields on an existing session. Enforces event scope of the API key. Audits before/after.",
      "speaker",
      true
    ),
  },
  {
    tier: "speaker",
    write: false,
    handler: listCfpSubmissions,
    def: makeDef(
      "list_cfp_submissions",
      "List CFP (call-for-papers) submissions for an event, optionally filtered by status. Requires Speaker Administrator.",
      {
        type: "object",
        properties: {
          eventId: {
            type: "string",
            description:
              "The event ID. Required when using a system-wide key; an event-scoped key inherits its own event.",
          },
          status: {
            type: "string",
            description: `Optional: ${CFP_STATUSES.join(", ")}`,
          },
        },
      },
      "Lists CFP submissions for an event with optional status filter. Includes submitter identity and talk metadata.",
      "speaker",
      false
    ),
  },
  {
    tier: "speaker",
    write: true,
    handler: setCfpStatus,
    def: makeDef(
      "set_cfp_status",
      "Set the status of a CFP submission (e.g. ACCEPTED, DECLINED, WAITLISTED). For those three, the speaker is emailed automatically unless notify=false. Requires Speaker Administrator.",
      {
        type: "object",
        properties: {
          eventId: {
            type: "string",
            description:
              "The event ID the submission belongs to. Required when using a system-wide key; an event-scoped key inherits its own event.",
          },
          submissionId: { type: "string", description: "The CFP submission ID" },
          status: { type: "string", description: CFP_STATUSES.join(", ") },
          notify: {
            type: "boolean",
            description: "Send the speaker email for ACCEPTED/DECLINED/WAITLISTED. Default true.",
          },
        },
        required: ["submissionId", "status"],
      },
      "Updates CFP status with event-scope enforcement. Optionally emails the speaker via notifyCfpStatusChange for accept/decline/waitlist.",
      "speaker",
      true
    ),
  },
  // Session lineup: add or remove one speaker row (#159).
  ...MCP_SESSION_SPEAKER_TOOLS,

  // ── event admin ──
  {
    tier: "event",
    write: true,
    handler: updateEvent,
    def: makeDef(
      "update_event",
      "Update event settings (name, description, status, dates, CFP/ticket/scholarship toggles, agent, socials). Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          name: { type: "string" },
          description: { type: "string" },
          status: { type: "string", description: EVENT_STATUSES.join(", ") },
          startDate: { type: "string", description: "ISO date (YYYY-MM-DD, midnight UTC) or date-time with Z or an offset; send either date or both. The result must keep endDate >= startDate, checked against the stored value of the date you omit" },
          endDate: { type: "string", description: "ISO date (YYYY-MM-DD) or date-time with Z or an offset; see startDate" },
          scheduleOnDateChange: {
            type: "string",
            description: 'Only "keep". Required when the dates move to different UTC calendar days and the event already has sessions; the sessions stay on their current days. Clearing the schedule is organizer-UI only',
          },
          timezone: { type: "string" },
          websiteUrl: { type: "string" },
          supportEmail: { type: "string" },
          hashtag: { type: "string" },
          xHandle: { type: "string" },
          linkedinUrl: { type: "string" },
          cfpOpen: { type: "boolean" },
          cfpCloseDate: { type: "string", description: "ISO date" },
          scholarshipOpen: { type: "boolean" },
          ticketSaleOpen: { type: "boolean" },
          agentEnabled: { type: "boolean" },
          agentName: { type: "string" },
          agentGreeting: { type: "string" },
          totalCapacity: { type: "number" },
        },
      },
      "Allowlisted patch of event settings in a serializable transaction. startDate/endDate use the Event Details form's date-change plan: a move to other calendar days under an existing schedule is refused unless scheduleOnDateChange is \"keep\"; sessions are never deleted. Revalidates the event page on a date change. Audits the patch plus previousStartDate/previousEndDate. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: createSession,
    def: makeDef(
      "create_session",
      "Create a new schedule session for an event. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string" },
          title: { type: "string" },
          startTime: { type: "string", description: "ISO datetime" },
          endTime: { type: "string", description: "ISO datetime" },
          description: { type: "string" },
          sessionType: { type: "string", description: SESSION_TYPES.join(", ") },
          speakerName: { type: "string" },
          speakerTitle: { type: "string" },
          speakerCompany: { type: "string" },
          speakerBio: { type: "string" },
          trackId: { type: "string" },
          roomId: { type: "string" },
          isPublished: { type: "boolean" },
        },
        required: ["title", "startTime", "endTime"],
      },
      "Creates a session (draft by default). Audits create. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: updateSession,
    def: makeDef(
      "update_session",
      "Update or publish an existing session (schedule, room, track, publish state, speaker fields). Requires Event Administrator.",
      {
        type: "object",
        properties: {
          sessionId: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          startTime: { type: "string" },
          endTime: { type: "string" },
          isPublished: { type: "boolean" },
          sessionType: { type: "string", description: SESSION_TYPES.join(", ") },
          trackId: { type: "string" },
          roomId: { type: "string" },
          slidesUrl: { type: "string" },
          recordingUrl: { type: "string" },
          speakerName: { type: "string" },
          speakerTitle: { type: "string" },
          speakerCompany: { type: "string" },
          speakerBio: { type: "string" },
          speakerPhoto: { type: "string" },
          speakerXHandle: { type: "string" },
          speakerLinkedin: { type: "string" },
        },
        required: ["sessionId"],
      },
      "Allowlisted patch of session fields with event-scope check. Audits the patch.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: updateTrack,
    def: makeDef(
      "update_track",
      "Update a track's public presentation: icon, marketing description, display order, and whether it appears in the public track list. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          trackId: { type: "string", description: "The track ID (see list_tracks)" },
          eventId: { type: "string", description: "Optional for an event-scoped key; required for a system-wide key. Must be the track's event" },
          icon: { type: ["string", "null"], description: `One of: ${TRACK_ICON_TOKENS.join(", ")}; null clears` },
          marketingDescription: { type: ["string", "null"], description: "Public track blurb, trimmed, at most 600 characters; blank or null clears" },
          orderIndex: { type: "integer", description: "Display order, 0-999; ties sort by name" },
          listed: { type: "boolean", description: "false keeps the track on the schedule but out of the public track list (e.g. keynotes)" },
        },
        required: ["trackId"],
      },
      "PATCH of the presentation fields the organizer track modal leaves alone (#1826) plus listed (#1983). Unknown keys and empty updates are rejected before any read. The track must belong to the caller's event (the event-scoped key's, or the eventId a system-wide key names). Returns id, name, icon, orderIndex, listed, marketingDescription. Revalidates / and the track's event page. Audits MCP_UPDATE_TRACK with the patch and previous values. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: upsertFaq,
    def: makeDef(
      "upsert_faq",
      "Create a new FAQ item, or update an existing one when 'id' is provided. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string" },
          id: { type: "string", description: "Provide to update an existing FAQ item" },
          question: { type: "string" },
          answer: { type: "string" },
          category: { type: "string" },
          isPublished: { type: "boolean" },
          displayOrder: { type: "number" },
        },
      },
      "Creates or updates a FAQ item. Update path enforces event scope on the existing row.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: updateEventPageConfigTool,
    def: makeDef(
      "update_event_page_config",
      "Update the public event landing page content (hero headline/subhead/CTA, about body, logo, hero image, hero background video + poster, accent color, sizzle reel, section order/visibility). Every text/URL field also accepts null to clear it. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          heroHeadline: { type: ["string", "null"], description: "null clears" },
          heroSubhead: { type: ["string", "null"], description: "null clears" },
          heroCtaLabel: { type: ["string", "null"], description: "null clears" },
          heroCtaHref: { type: ["string", "null"], description: "https URL or site-relative path (e.g. /events/slug/register); null clears" },
          aboutBody: { type: ["string", "null"], description: "About section body (Markdown/plain text; rendered safely); null clears" },
          logoUrl: { type: ["string", "null"], description: "https image URL; null clears" },
          heroImageUrl: { type: ["string", "null"], description: "https image URL; null clears" },
          heroVideoUrl: { type: ["string", "null"], description: "https URL or site-relative path to the hero background video; null clears" },
          heroPosterUrl: { type: ["string", "null"], description: "https URL or site-relative path to the hero poster image; null clears" },
          accentColor: { type: ["string", "null"], description: "Hex color like #ef8b39; null clears" },
          sizzleVideoUrl: { type: ["string", "null"], description: "https URL or site-relative path; stored on Event; null clears" },
          sizzlePosterUrl: { type: ["string", "null"], description: "https URL or site-relative path; stored on Event; null clears" },
          sections: {
            type: "array",
            items: { type: "object" },
            description: "Full ordered list of { key, visible } section entries; unknown keys drop, missing keys append with defaults",
          },
          expectedUpdatedAt: {
            type: ["string", "null"],
            description: "Optional ISO timestamp of the EventPageConfig.updatedAt you last read; null means 'expect no row yet'; omit to pin to the current row",
          },
        },
      },
      "PATCH over the same validators + updatedAt-guarded transaction the organizer UI uses (parseSectionConfig, SSRF-safe URL normalizers, hex accent check). Omitted fields keep their current value; send null to clear one. Audits MCP_UPDATE_EVENT_PAGE_CONFIG. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: uploadEventImageTool,
    def: makeDef(
      "upload_event_image",
      "Upload a PNG, JPEG, or WebP image to this install's UploadThing app and, by default, store the URL on one event image field. kind: hero (EventPageConfig.heroImageUrl), heroPoster (EventPageConfig.heroPosterUrl), logo (EventPageConfig.logoUrl), banner (Event.bannerUrl), or sizzlePoster (Event.sizzlePosterUrl). Organization homepage images are not accepted. Provide exactly one source: sourceUrl (https only; the server fetches it) or dataBase64 plus contentType plus filename. dataBase64 is capped at 3MB of decoded bytes (3145728) because Vercel serverless request bodies are about 4.5MB and base64 expands by about 4/3, so an 8MB image cannot be inlined — use sourceUrl for larger files, up to 8MB for hero, heroPoster, banner, and sizzlePoster, and 4MB for logo. Bytes are sniffed; SVG is rejected; a non-empty declared type or response Content-Type that disagrees with the sniffed type is rejected. apply defaults to true. dryRun validates and fetches or decodes only (no upload, no write) and returns url and key as null. expectedUpdatedAt, when omitted, is pinned to the target row read at the start of the call: EventPageConfig.updatedAt for hero, heroPoster, and logo; Event.updatedAt for banner and sizzlePoster. The write is a compare-and-swap on that timestamp (null means the EventPageConfig row must not exist yet). A conflict, a rejected UploadThing URL, or a failed audit deletes the uploaded file by its key. When apply is true the field write and the audit row commit in one transaction, so an audit failure rolls the field back before that delete. Empty eventId uses the API key's scoped event. Requires event_admin or higher. Audits MCP_UPLOAD_EVENT_IMAGE.",
      {
        type: "object",
        properties: {
          eventId: {
            type: "string",
            description:
              "Event ID. Empty string or omitted uses the API key's scoped event. Required for a system-wide key.",
          },
          kind: {
            type: "string",
            description:
              "hero, heroPoster, logo, banner, or sizzlePoster. Organization homepage images are not accepted.",
          },
          sourceUrl: {
            type: "string",
            description:
              "https URL the server fetches. Required path for files over the 3MB dataBase64 cap, up to 8MB (4MB for logo). http, credentials, IP literals, and private DNS answers are rejected.",
          },
          dataBase64: {
            type: "string",
            description:
              "Base64 image bytes. Decoded payload must be at most 3MB (3145728 bytes). Use sourceUrl above that.",
          },
          contentType: {
            type: "string",
            description:
              "Declared type for dataBase64 (image/png, image/jpeg, or image/webp). Must match the sniffed bytes. Do not send this with sourceUrl.",
          },
          filename: {
            type: "string",
            description: "Filename for dataBase64. Do not send this with sourceUrl.",
          },
          apply: {
            type: "boolean",
            description:
              "When true (default), write the UploadThing URL onto the kind's field. When false, upload only.",
          },
          dryRun: {
            type: "boolean",
            description:
              "When true, validate and fetch or decode only. No upload and no write. url and key are null. Default false.",
          },
          expectedUpdatedAt: {
            type: ["string", "null"],
            description:
              "ISO timestamp of the target row's updatedAt: EventPageConfig.updatedAt for hero, heroPoster, and logo; Event.updatedAt for banner and sizzlePoster. Omit to pin to the row read at the start of this call. null means the EventPageConfig row must not exist yet (create). For banner and sizzlePoster, null conflicts because the Event row already exists.",
          },
        },
        required: ["kind"],
      },
      "Uploads to this install's UploadThing app (server holds the token) and compare-and-swaps exactly one image column. Does not rewrite EventPageSection rows. dataBase64 decoded cap is 3MB; sourceUrl carries larger files up to 8MB (logo 4MB). https only. png/jpeg/webp by magic bytes, never SVG. A failed field write or a failed audit deletes the uploaded key. When apply is true the audit row commits in the same transaction as the field, so an audit failure rolls the field back. Audits MCP_UPLOAD_EVENT_IMAGE. Requires event_admin or higher. Organization homepage images and video are out of scope.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: updateEventTravelContentTool,
    def: makeDef(
      "update_event_travel_content",
      "Update the public event Hotel & Travel section (hotel blocks + transit info). Parking stays on the venue. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          hotels: {
            type: "array",
            items: { type: "object" },
            description: "Hotel blocks: { id?, name, rate?, bookingDeadline? (YYYY-MM-DD), bookingUrl?, address?, notes? }",
          },
          transitInfo: { type: ["string", "null"], description: "Free-text transit guidance; null clears it" },
          expectedUpdatedAt: {
            type: ["string", "null"],
            description: "Optional ISO timestamp of the EventPageConfig.updatedAt you last read; null means 'expect no row yet'; omit to pin to the current row",
          },
        },
      },
      "PATCH over the same sanitizeTravelContent the public page uses: a transit-only edit keeps existing hotel blocks and vice versa. The write is pinned to the snapshot it merged from (or to expectedUpdatedAt), so a concurrent edit is rejected with a conflict rather than silently undone. Invalid hotel blocks are dropped, not rejected. Audits MCP_UPDATE_EVENT_TRAVEL_CONTENT. Requires event_admin or higher.",
      "event",
      true
    ),
  },

  // ── conference-os admin (system) ──
  {
    tier: "system",
    write: false,
    handler: listAllEvents,
    def: makeDef(
      "list_all_events",
      "List every event in the system with status and dates. Requires Conference OS Administrator.",
      { type: "object", properties: {} },
      "Returns all events (id, name, slug, status, start/end). Cross-event; cos_admin only.",
      "system",
      false
    ),
  },
  {
    tier: "system",
    write: true,
    handler: createEvent,
    def: makeDef(
      "create_event",
      "Create a new conference/event. Requires Conference OS Administrator.",
      {
        type: "object",
        properties: {
          name: { type: "string" },
          slug: { type: "string", description: "Optional; derived from name if omitted" },
          description: { type: "string" },
          startDate: { type: "string", description: "ISO date" },
          endDate: { type: "string", description: "ISO date" },
          timezone: { type: "string" },
          status: { type: "string", description: EVENT_STATUSES.join(", ") },
        },
        required: ["name", "startDate", "endDate"],
      },
      "Creates an Event row. Slug is slugified from name when omitted. Audits create.",
      "system",
      true
    ),
  },
  {
    tier: "system",
    write: true,
    handler: createApiKeyTool,
    def: makeDef(
      "create_api_key",
      "Mint a new role-scoped API key (returns the token once). Requires Conference OS Administrator.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Human label for the key" },
          mcpRole: {
            type: "string",
            description: "speaker_admin | event_admin | cos_admin",
          },
          eventId: {
            type: "string",
            description: "Required for speaker_admin/event_admin; omit for a system-wide cos_admin key",
          },
          scopes: {
            type: "array",
            items: { type: "string" },
            description: "Optional REST scope override; defaults to the role bundle",
          },
          expiresInDays: { type: "number", description: "Optional expiry in days" },
        },
        required: ["name", "mcpRole"],
      },
      "Mints an ApiKey with mcpRole + scopes. Token returned once. speaker/event roles require eventId.",
      "system",
      true
    ),
  },
  {
    tier: "system",
    write: true,
    siteContentScope: MCP_SCOPE_HOMEPAGE_WRITE,
    handler: updateOrganizationHomepageTool,
    def: makeDef(
      "update_organization_homepage",
      "Update the site-wide homepage fields on the Organization: hero headline/subhead, sizzle reel, hero background media, the parent brand site (parentSiteUrl, parentSiteName), the featured event, and the curated Past Speakers list (featuredSpeakerNames, in display order). Every text/URL field accepts null to clear it. Requires Conference OS Administrator, or a site admin signed in with MCP access (homepage:write).",
      {
        type: "object",
        properties: {
          heroHeadline: { type: ["string", "null"], description: "null clears" },
          heroSubhead: { type: ["string", "null"], description: "null clears" },
          sizzleVideoUrl: { type: ["string", "null"], description: "https URL or site-relative path; null clears" },
          sizzlePosterUrl: { type: ["string", "null"], description: "https URL or site-relative path; null clears" },
          heroBackgroundImageUrl: { type: ["string", "null"], description: "https URL or site-relative path; null clears" },
          heroBackgroundVideoUrl: { type: ["string", "null"], description: "https URL or site-relative path; null clears" },
          heroBackgroundPosterUrl: { type: ["string", "null"], description: "https URL or site-relative path; null clears" },
          parentSiteUrl: {
            type: ["string", "null"],
            description: "Absolute https URL of the parent brand site. When set, every public page shows a parent-site bar (links from the SITE PARENT_BAR navigation rows) and the header logo links here. http:// and site paths are rejected; a bare domain is promoted to https://. null clears (single header)",
          },
          parentSiteName: {
            type: ["string", "null"],
            description: "Parent brand name (max 80): the parent bar's accessible label and the logo's \"<name> home\" label. null clears (falls back to the organization name)",
          },
          featuredEventId: {
            type: ["string", "null"],
            description: "Event id the homepage leads with (its /events/<slug> page renders the composed homepage); null or empty un-features",
          },
          featuredSpeakerNames: {
            type: ["array", "null"],
            items: { type: "string" },
            description: "Curated Past Speakers by exact Session.speakerName, in display order (max 50). The homepage grid shows up to 12 that have a photo; keep the list at 12 or fewer, because the current reader fetches at most 13 curated rows alphabetically before restoring this order. Duplicates drop; [] or null un-curates (falls back to recent speakers)",
          },
        },
      },
      "PATCH over the organizer form's own URL validator and normalizer (organizationUrlFieldError, normalizeOrganizationInput) inside a serializable transaction on the Organization singleton; never creates the row. featuredEventId must name an existing event. Omitted fields keep their value. Revalidates /, the organizer form, and the new and previous featured event pages. Audits MCP_UPDATE_ORGANIZATION_HOMEPAGE. Requires cos_admin (org-wide write), or a site admin's MCP sign-in holding homepage:write.",
      "system",
      true
    ),
  },
  {
    tier: "system",
    write: true,
    siteContentScope: MCP_SCOPE_HOMEPAGE_WRITE,
    handler: addHomepageSectionTool,
    def: makeDef(
      "add_homepage_section",
      "Add one hidden, config-less site-wide homepage section after the last one. Idempotent by key when the type matches; refuses on an empty homepage, which must be adopted first. Then use set_homepage_order to place and show it and update_homepage_section_config to configure it. Requires Conference OS Administrator, or a site admin signed in with MCP access (homepage:write).",
      {
        type: "object",
        properties: {
          key: { type: "string", description: "New HomepageSection key: 1–64 lowercase letters and digits in hyphen-separated words, starting with a letter (for example home-reel)" },
          type: { type: "string", description: "HomepageSection type, for example SIZZLE_REEL" },
        },
        required: ["key", "type"],
      },
      "Validates key and type before database access, then uses a serializable transaction on the Organization singleton. Reads all sections; refuses an empty homepage; returns an existing same-key/same-type row, rejects a different type, then checks the row cap. Appends a hidden row with empty config and max(orderIndex) + 1 using createMany skipDuplicates, then re-reads and checks the winning row's type. Returns created, key, type, orderIndex, isVisible, updatedAt. Revalidation and audit (MCP_ADD_HOMEPAGE_SECTION) run only on create. Requires cos_admin (org-wide write), or a site admin's MCP sign-in holding homepage:write.",
      "system",
      true
    ),
  },
  {
    tier: "system",
    write: true,
    siteContentScope: MCP_SCOPE_HOMEPAGE_WRITE,
    handler: setHomepageOrderTool,
    def: makeDef(
      "set_homepage_order",
      "Set the order and visibility of the site-wide homepage sections. Send the FULL ordered list: every existing section key exactly once, in display order. Visibility here is the stored default: an active campaign phase's showKeys/hideKeys overlay it on the public page, so a hidden section can still render (and a visible one be hidden) while that phase runs. Requires Conference OS Administrator, or a site admin signed in with MCP access (homepage:write).",
      {
        type: "object",
        properties: {
          sections: { type: "array", items: { type: "object" }, description: "Every existing section exactly once, in display order, as { key: string, isVisible: boolean } entries (no other fields)" },
        },
        required: ["sections"],
      },
      "Full-list replace inside the organizer editor's serializable transaction on the Organization singleton. Omitted, unknown, or duplicate keys are rejected before any write; each row write is guarded on the updatedAt read in that transaction, so a concurrent edit is a conflict with nothing written. Returns the saved rows (key, type, orderIndex, isVisible, updatedAt). Revalidates /, the homepage editor, and the featured event page. Audits MCP_SET_HOMEPAGE_ORDER. Requires cos_admin (org-wide write), or a site admin's MCP sign-in holding homepage:write.",
      "system",
      true
    ),
  },
  {
    tier: "system",
    write: true,
    siteContentScope: MCP_SCOPE_HOMEPAGE_WRITE,
    handler: updateHomepageSectionConfigTool,
    def: makeDef(
      "update_homepage_section_config",
      "Replace one site-wide homepage section's config, validated by that section type's renderer parser. Display-only types (for example NEWSLETTER, CONTACT, SPONSOR_MARQUEE, EVENTS_DIRECTORY) have no config and are rejected. Parsers normalize: unknown fields and invalid array entries are silently dropped, so read the returned config to see what was saved. Requires Conference OS Administrator, or a site admin signed in with MCP access (homepage:write).",
      {
        type: "object",
        properties: {
          key: { type: "string", description: "Existing HomepageSection key" },
          config: { type: "object", description: "Full replacement config for the section's type" },
          expectedUpdatedAt: { type: ["string", "null"], description: "ISO updatedAt from your last read; a mismatch is a conflict. Omitted or null pins to the row read at write time" },
        },
        required: ["key", "config"],
      },
      "Runs the organizer editor's config transaction: parseHomepageSectionConfig for the stored type, an idempotence round-trip of the normalized output, and an updatedAt-guarded write on the Organization singleton. Never changes key, type, order, or visibility. Returns the normalized config and new updatedAt. Revalidates /, the homepage editor, and the featured event page. Audits MCP_UPDATE_HOMEPAGE_SECTION_CONFIG. Requires cos_admin (org-wide write), or a site admin's MCP sign-in holding homepage:write.",
      "system",
      true
    ),
  },

  // ── Site-wide footer (#2283) — cos_admin only ──
  ...MCP_SITE_FOOTER_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    noEventTarget: t.noEventTarget,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── Site-wide announcement strip — cos_admin only ──
  ...MCP_SITE_ANNOUNCEMENT_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    noEventTarget: t.noEventTarget,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── CRM (#880) — thin wrappers over src/lib/crm/local.ts ──
  ...MCP_CRM_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── Legal / policies (#2084) — event policies + org-wide legal docs ──
  ...MCP_POLICY_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    requiredScopes: t.requiredScopes,
    noEventTarget: t.noEventTarget,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write,
      t.requiredScopes
    ),
  })),

  // ── Expenses / budget (#1188) — agents populate event P&L ──
  ...MCP_EXPENSE_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    requiredScopes: t.requiredScopes,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write,
      t.requiredScopes
    ),
  })),

  // ── Karma catalog (#1066) — agent-fulfillable community actions ──
  ...MCP_KARMA_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── Tenant design contract (#1152) — read-only resolved identity ──
  ...MCP_DESIGN_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── Pinned-install updates (#1096) — status + promote, cos_admin only ──
  ...MCP_INSTALL_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),
];

export const BY_NAME = new Map(REGISTRY.map((t) => [t.def.name, t]));

/** Full set of tool definitions (all tiers) — single source of truth for docs. */

export const MCP_TOOLS: readonly McpToolDefinition[] = REGISTRY.map((t) => t.def);

/** Only the tools a given role is permitted to see/call. */

export function toolsForRole(role: McpAuthContext["role"]): McpToolDefinition[] {
  return REGISTRY.filter(
    (t) => !isDeniedMcpTool(t.def.name) && roleCanReach(role, t.tier)
  ).map((t) => t.def);
}

/**
 * The tools one principal may see and call: everything its role reaches,
 * plus any site content tool it can call with a scope (#21). Used by
 * tools/list so the list matches what tools/call allows.
 */
export function toolsForPrincipal(ctx: McpAuthContext): McpToolDefinition[] {
  return REGISTRY.filter(
    (t) =>
      !isDeniedMcpTool(t.def.name) &&
      (roleCanReach(ctx.role, t.tier) ||
        canUseSiteContentTool(ctx, t.siteContentScope))
  ).map((t) => t.def);
}

// ─── Capability reference (docs + agent manifest) ────────
