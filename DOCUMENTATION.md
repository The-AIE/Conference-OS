# Conference OS — Reference Documentation

> ## ⚠️ This document is stale and is NOT canonical
>
> **Last updated 2026-03-19 — over 1,000 commits ago.** It was previously
> self-titled "Canonical"; it is not. [`docs/README.md`](./docs/README.md) is the
> index and the tiebreaker, and **executable code outranks this file on every
> question.**
>
> Verified wrong as of 2026-07-27:
> - Documents admin pages under “src/app/(admin)/admin/” — **that directory does
>   not exist.** The real surface is `src/app/(admin)/organizer/`; `/admin`
>   308-redirects (`next.config.ts`).
> - Documents a `NetworkingProfile` model with **zero matches** in
>   `prisma/schema.prisma`.
> - Documents **seven REST endpoint families** with no route handler.
> Removed routes: `/api/comms/schedule`, `/api/reports/daily`, and `/api/comms/ticklers`.
> Other scheduled work uses Inngest, while `vercel.json`
> schedules authenticated `GET /api/meetup/sync` and
> `GET /api/meetup/recordings-sync` jobs guarded by `CRON_SECRET`.
> - Its historical cron inventory is stale. The live `vercel.json` entries are
>   the two Vercel Cron Meetup sync routes above; other scheduled work runs on Inngest.
> - Its env table lists variables absent from `.env.example`, including
>   `API_SECRET_KEY`, a variable that does not exist in any source file.
> - Covers 29 of 123 Prisma models and 21 of 57 enums.
>
> Use [`GETTING_STARTED.md`](./GETTING_STARTED.md) for setup, `.env.example` for
> the environment contract, and `prisma/schema.prisma` for the data model.
> Issue #776 tracks replacing the mechanical sections of this file with
> generated output.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
   - [Tech Stack](#tech-stack)
   - [Project Structure](#project-structure)
   - [Route Groups](#route-groups)
   - [Authentication Flow](#authentication-flow)
   - [Database Design Philosophy](#database-design-philosophy)
2. [Database Schema Reference](#2-database-schema-reference)
   - [Enums](#enums)
   - [Models](#models)
3. [Authentication & Authorization](#3-authentication--authorization)
   - [Clerk Integration](#clerk-integration)
   - [Role System](#role-system)
   - [Middleware Configuration](#middleware-configuration)
   - [API Key Auth for REST Endpoints](#api-key-auth-for-rest-endpoints)
4. [Admin Panel](#4-admin-panel)
   - [Admin Pages](#admin-pages)
   - [Server Actions Reference](#server-actions-reference)
   - [Event Settings Tabs](#event-settings-tabs)
5. [Public Pages](#5-public-pages)
6. [Speaker & Sponsor Portals](#6-speaker--sponsor-portals)
7. [REST API Reference](#7-rest-api-reference)
   - [Response Format](#response-format)
   - [Pagination, Sort & Filter](#pagination-sort--filter)
   - [Events](#events-api)
   - [Registrations](#registrations-api)
   - [Sessions](#sessions-api)
   - [CFP Submissions](#cfp-api)
   - [Speakers](#speakers-api)
   - [Scholarships](#scholarships-api)
   - [Sponsors](#sponsors-api)
   - [Rooms](#rooms-api)
   - [FAQ](#faq-api)
   - [Comms](#comms-api)
   - [Reports](#reports-api)
   - [Stats](#stats-api)
   - [ESP Sync](#esp-sync-api)
   - [Check-in](#check-in-api)
   - [Registration Export](#registration-export-api)
8. [Integrations](#8-integrations)
   - [ESP Layer](#esp-layer)
   - [Webinar Providers](#webinar-providers)
   - [Monday.com Sync](#mondaycom-sync)
   - [Twilio SMS](#twilio-sms)
   - [Stripe Payments & Webhooks](#stripe-payments--webhooks)
   - [Anthropic AI Agent](#anthropic-ai-agent)
   - [Nano Banana Image Generation](#nano-banana-image-generation)
   - [UploadThing File Uploads](#uploadthing-file-uploads)
   - [Beehiiv Newsletter Sync](#beehiiv-newsletter-sync)
   - [Resend Transactional Email](#resend-transactional-email)
9. [Scheduled Jobs & Automation](#9-scheduled-jobs--automation)
10. [Deployment](#10-deployment)
    - [Vercel Deployment Steps](#vercel-deployment-steps)
    - [Environment Variable Checklist](#environment-variable-checklist)
    - [Historical Subdomain Routing Example](#historical-subdomain-routing-example)
    - [Custom Domain Config](#custom-domain-config)
11. [Security](#11-security)
    - [Security Model Summary](#security-model-summary)
    - [API Key Management](#api-key-management)
    - [Audit Logging](#audit-logging)
    - [Webhook Verification](#webhook-verification)

---

## 1. Architecture Overview

### Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js (App Router) |
| Language | TypeScript |
| Database | PostgreSQL |
| ORM | Prisma |
| Auth | Clerk |
| Payments | Stripe |
| Email | Resend |
| SMS | Twilio |
| AI | Anthropic Claude (claude-sonnet-4-20250514) |
| Image Gen | Nano Banana |
| File Uploads | UploadThing |
| Hosting | Vercel |

### Project Structure

```
conference-os/
  prisma/
    schema.prisma          # Single schema file with all models
  src/
    app/
      (admin)/organizer/   # Protected organizer panel (Clerk auth required)
      (portals)/
        speaker/[slug]/    # Speaker portal
        sponsor/[slug]/    # Sponsor portal
      (public)/[eventSlug]/ # Public event pages
      api/
        v1/                # REST API (API key auth)
        webhooks/stripe/   # Stripe webhook handler
        support/chat/      # AI support agent endpoint
        docs/              # API documentation
        events/[eventSlug]/tickets/validate-discount/ # Discount validation
      checkin/[slug]/      # Check-in kiosk page
      reports/[token]/     # Token-gated report viewer
    lib/
      auth.ts              # Clerk auth helpers (getAuthUser, requireRole)
      api-auth.ts          # API key validation for REST endpoints
      db.ts                # Prisma client singleton
      agent.ts             # Anthropic AI support agent
      comms.ts             # Speaker communication templates + sending
      esp/                 # ESP provider abstraction layer
      webinar/             # Webinar provider abstraction layer
      monday.ts            # Monday.com GraphQL integration
      sms.ts               # Twilio SMS
      stripe.ts            # Stripe client
      resend.ts            # Resend email client
      reports/             # Report generation logic
    middleware.ts          # Clerk middleware (route protection)
  vercel.json              # Cron job definitions
  next.config.mjs          # Subdomain routing rewrites
  .env.example             # All required env vars
```

### Route Groups

Next.js route groups (parenthesized folder names) organize the app without affecting URL paths:

| Route Group | URL Prefix | Auth | Purpose |
|---|---|---|---|
| `(admin)` | `/admin/*` | Clerk (admin role) | Event management dashboard |
| `(portals)` | `/speaker/*`, `/sponsor/*` | Clerk (any signed-in user) | Speaker and sponsor self-service |
| `(public)` | `/[eventSlug]/*` | None | Public event pages |
| `api/v1` | `/api/v1/*` | API key (Bearer token) | REST API |

### Authentication Flow

1. **Browser sessions** -- Clerk handles sign-in/sign-up. Middleware (`src/middleware.ts`) protects `/organizer`, `/speaker`, `/sponsor`, `/api/admin`, `/api/comms`, `/api/profile`, `/api/meetup`, and `/api/inngest`; `/organizer/admin` pages add server-side `requireAuthorized("organizer:admin")` or `requireSiteAdmin()` authorization. Public routes are excluded from Clerk protection.
2. **REST API** -- Every `/api/v1/*` endpoint validates a Bearer token via `validateApiKey()`. Its prefix narrows the active-key candidates, then bcrypt verifies the token against `ApiKey.keyHash`. Scopes are checked per-endpoint.
3. **Scheduled work** -- Vercel Cron invokes `/api/meetup/sync` and `/api/meetup/recordings-sync`; both routes authenticate with `CRON_SECRET`. Inngest invokes the remaining scheduled and background functions through the Inngest route.
4. **Stripe webhooks** -- Signature verification using `stripe.webhooks.constructEvent`.

### Database Design Philosophy

- **Event-centric**: Nearly every model has an `eventId` foreign key. Events are the top-level organizational unit.
- **Multi-tenant by design**: API keys can be scoped to a single event, and the API enforces event-level access control.
- **Audit trail**: The `AuditLog` model records sensitive operations (email blasts, scholarship decisions, etc.) with `performedBy`, `targetType`, `targetId`, and JSON `details`.
- **ESP-agnostic**: The `EspSync` model logs every sync attempt regardless of provider, enabling provider switches without data loss.
- **CUIDs everywhere**: All primary keys use `@default(cuid())` for URL-safe, collision-resistant IDs.

---

## 2. Database Schema Reference

### Enums

| Enum | Values |
|---|---|
| `RoomType` | `MAIN_STAGE`, `BREAKOUT`, `WORKSHOP`, `KEYNOTE`, `EXPO`, `NETWORKING`, `GREEN_ROOM`, `REGISTRATION` |
| `EventStatus` | `DRAFT`, `PUBLISHED`, `CANCELLED`, `COMPLETED` |
| `EventFormat` | `IN_PERSON`, `VIRTUAL`, `HYBRID` |
| `EspProvider` | `BEEHIIV`, `KIT`, `MAILCHIMP`, `ACTIVECAMPAIGN`, `HUBSPOT`, `SENDGRID`, `CUSTOM` |
| `WebinarProvider` | `LIVESTORM`, `ZOOM`, `YOUTUBE_LIVE`, `STREAMYARD`, `CUSTOM_RTMP` |
| `RegistrationStatus` | `PENDING`, `CONFIRMED`, `CANCELLED`, `CHECKED_IN` |
| `ScholarshipCategory` | `UNDERREPRESENTED_IN_TECH`, `VETERAN`, `MILITARY_FAMILY`, `STUDENT`, `CAREER_TRANSITION`, `NONPROFIT_PARTNER` |
| `ScholarshipStatus` | `PENDING`, `APPROVED`, `DENIED`, `CODE_SENT`, `REGISTERED` |
| `TalkFormat` | `KEYNOTE`, `SESSION`, `LIGHTNING`, `WORKSHOP`, `PANEL` |
| `TalkLevel` | `BEGINNER`, `INTERMEDIATE`, `ADVANCED`, `ALL_LEVELS` |
| `CfpStatus` | `SUBMITTED`, `UNDER_REVIEW`, `ACCEPTED`, `DECLINED`, `WAITLISTED`, `WITHDRAWN`, `CONFIRMED`, `NO_SHOW` |
| `SpeakerCommType` | `CFP_RECEIVED`, `CFP_UNDER_REVIEW`, `CFP_ACCEPTED`, `CFP_DECLINED`, `CFP_WAITLISTED`, `CONFIRM_ATTENDANCE`, `SESSION_DETAILS`, `LOGISTICS_REMINDER`, `TALK_PREP_CHECKLIST`, `SLIDE_SUBMISSION_REMINDER`, `FINAL_BRIEFING`, `DAY_BEFORE_REMINDER`, `MORNING_OF`, `POST_EVENT_THANKYOU`, `RECORDING_AVAILABLE`, `NEXT_CFP_INVITE`, `CUSTOM` |
| `CommChannel` | `EMAIL` |
| `CommStatus` | `PENDING`, `SCHEDULED`, `SENT`, `DELIVERED`, `OPENED`, `CLICKED`, `BOUNCED`, `FAILED` |
| `SessionType` | `TALK`, `KEYNOTE`, `WORKSHOP`, `PANEL`, `BREAK`, `LUNCH`, `NETWORKING`, `LIGHTNING` |
| `PromoterReportType` | `REGISTRATION_SUMMARY`, `TICKET_SALES`, `SCHOLARSHIP_SUMMARY`, `SPONSOR_SUMMARY`, `FULL_EVENT_REPORT`, `DAILY_UPDATE` |
| `MessageRole` | `USER`, `ASSISTANT`, `SYSTEM` |
| `VirtualSessionStatus` | `SCHEDULED`, `LIVE`, `ENDED`, `CANCELLED` |
| `VolunteerStatus` | `APPLIED`, `APPROVED`, `DECLINED`, `CONFIRMED`, `CHECKED_IN`, `NO_SHOW` |
| `MondaySyncType` | `VOLUNTEERS`, `REGISTRATIONS`, `SPONSORS`, `CFP_SUBMISSIONS`, `TASKS`, `CRM_CONTACTS` |
| `SponsorAssetType` | `LOGO`, `EMAIL_AD`, `BANNER`, `BOOTH_GRAPHIC`, `VIDEO`, `DOCUMENT` |

### Models

#### Venue
Physical location for events.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `name` | String | Venue name |
| `address` | String | Street address |
| `city` | String | |
| `state` | String | |
| `zip` | String? | Optional |
| `country` | String | Default `"US"` |
| `website` | String? | |
| `mapUrl` | String? | Link to map / directions |
| `parkingInfo` | String? | Parking instructions |
| `accessibilityInfo` | String? | Accessibility notes |
| `wifiNetwork` | String? | Shared with attendees during event |
| `wifiPassword` | String? | Shared with attendees during event |
| `emergencyContact` | String? | |
| `floorPlanUrl` | String? | |

**Relations**: has many `Room`s, has many `Event`s.

#### Room
A room within a venue.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `venueId` | String | FK to Venue |
| `name` | String | |
| `capacity` | Int | Max occupancy |
| `softCapacity` | Int? | Comfortable capacity |
| `roomType` | RoomType | Default `BREAKOUT` |
| `floor` | String? | |
| `building` | String? | |
| `avEquipment` | Json? | AV equipment details |
| `accessibleEntrance` | Boolean | Default `true` |
| `notes` | String? | |
| `isActive` | Boolean | Default `true` |

**Relations**: belongs to `Venue`, has many `Track`s, has many `Session`s.

#### Event
The central model. Everything revolves around events.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `name` | String | Event title |
| `slug` | String | Unique, URL-safe identifier |
| `description` | String? | |
| `startDate` | DateTime | |
| `endDate` | DateTime | |
| `venueId` | String? | FK to Venue (null for virtual-only) |
| `bannerUrl` | String? | Banner/hero image |
| `websiteUrl` | String? | External website |
| `xHandle` | String? | X/Twitter handle |
| `linkedinUrl` | String? | |
| `hashtag` | String? | Official hashtag |
| `status` | EventStatus | Default `DRAFT` |
| `totalCapacity` | Int? | Overall attendee cap |
| `eventFormat` | EventFormat | Default `IN_PERSON` |
| `webinarProvider` | WebinarProvider? | For virtual/hybrid events |
| `webinarAccountId` | String? | |
| `webinarApiKey` | String? | |
| `agentEnabled` | Boolean | Default `true` |
| `agentName` | String | Default `"Aiden"` |
| `agentContext` | String? | Extra context for the AI agent |
| `espProvider` | EspProvider? | |
| `espListId` | String? | ESP list/audience ID |
| `espEnabled` | Boolean | Default `false` |
| `cfpOpen` | Boolean | Default `false` |
| `cfpCloseDate` | DateTime? | |
| `scholarshipOpen` | Boolean | Default `false` |
| `ticketSaleOpen` | Boolean | Default `false` |
| `networkingEnabled` | Boolean | Default `true` |
| `codeOfConduct` | String? | Markdown/HTML |
| `refundPolicy` | String? | |
| `privacyPolicy` | String? | |
| `photoPolicy` | String? | |
| `accessibilityPolicy` | String? | |
| `mondayBoardId` | String? | Monday.com board ID |
| `mondayApiKey` | String? | Monday.com API key |

**Relations**: has many `TicketType`, `Registration`, `ScholarshipApplication`, `Session`, `Track`, `EventSponsor`, `CfpSubmission`, `DiscountCode`, `SpeakerComm`, `SupportChat`, `FaqItem`, `PromoterReport`, `EspSync`, `ApiKey`, `NetworkingProfile`, `Volunteer`, `MondaySync`, `AuditLog`, `EventPolicy`.

#### EventPolicy
Custom policies beyond the built-in policy fields on Event.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `title` | String | Policy title |
| `body` | String | Policy content |
| `isPublished` | Boolean | Default `true` |
| `displayOrder` | Int | Default `0` |

#### TicketType
Defines a class of ticket for an event.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `name` | String | e.g. "Early Bird", "VIP" |
| `description` | String? | |
| `price` | Int | In cents |
| `quantity` | Int | Total available |
| `sold` | Int | Default `0`; records imported Eventbrite occupancy |
| `isScholarship` | Boolean | Scholarship ticket type |
| `isComped` | Boolean | Complimentary ticket |
| `isVirtual` | Boolean | Virtual-only ticket |
| `saleStartsAt` | DateTime? | |
| `saleEndsAt` | DateTime? | |
| `espTagId` | String? | ESP segment identifier |

#### Registration
An individual attendee registration.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `ticketTypeId` | String | FK to TicketType |
| `clerkUserId` | String | Clerk user ID |
| `firstName`, `lastName`, `email` | String | |
| `organization`, `jobTitle` | String? | |
| `xHandle`, `linkedinUrl` | String? | Social links |
| `checkInAt` | DateTime? | Null until checked in |
| `qrCode` | String | Unique, auto-generated CUID |
| `stripePaymentId` | String? | Stripe payment intent ID |
| `discountCodeId` | String? | FK to DiscountCode |
| `isScholarship` | Boolean | Default `false` |
| `espSynced` | Boolean | Default `false` |
| `status` | RegistrationStatus | Default `CONFIRMED` |

#### DiscountCode

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `code` | String | Unique code string |
| `discountPercent` | Int? | Percentage discount |
| `discountAmount` | Int? | Fixed amount in cents |
| `maxUses` | Int? | Null = unlimited |
| `uses` | Int | Default `0` |
| `isScholarship` | Boolean | Default `false` |
| `expiresAt` | DateTime? | |

#### ScholarshipApplication

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `firstName`, `lastName`, `email` | String | |
| `phone` | String? | |
| `organization` | String? | |
| `category` | ScholarshipCategory | |
| `categoryDetail` | String? | Additional context |
| `careerSituation` | String | Free text |
| `whyAttending` | String | Free text |
| `linkedinUrl`, `xHandle` | String? | |
| `referredBy` | String? | |
| `status` | ScholarshipStatus | Default `PENDING` |
| `reviewedBy` | String? | Optional legacy field; current approve and deny writers leave it unset |
| `reviewNotes` | String? | |
| `discountCodeId` | String? | Optional FK to DiscountCode; current approve and deny writers leave it unset |

#### CfpSubmission
A Call for Papers submission.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `clerkUserId` | String? | Null for anonymous submissions |
| `firstName`, `lastName`, `email` | String | |
| `bio` | String | Speaker biography |
| `photoUrl` | String? | |
| `organization`, `jobTitle` | String? | |
| `linkedinUrl`, `xHandle`, `websiteUrl` | String? | |
| `talkTitle` | String | |
| `talkAbstract` | String | |
| `talkFormat` | TalkFormat | |
| `talkLevel` | TalkLevel | |
| `trackPreference` | String? | |
| `slidesUrl`, `videoUrl` | String? | Supporting materials |
| `speakerNotes` | String? | Private notes to reviewers |
| `travelNeeds` | Boolean | Default `false` |
| `travelDetails` | String? | |
| `avNeeds` | String? | |
| `shirtSize` | String? | |
| `status` | CfpStatus | Default `SUBMITTED` |
| `sessionId` | String? | FK to Session (set when accepted and scheduled) |

**Relations**: has many `CfpScore`, has many `SpeakerComm`, optionally linked to one `Session`.

#### CfpScore
A reviewer's score for a CFP submission. Unique constraint on `[submissionId, reviewerClerkId]` ensures one score per reviewer per submission.

| Field | Type | Notes |
|---|---|---|
| `submissionId` | String | FK to CfpSubmission |
| `reviewerClerkId` | String | Clerk user ID |
| `relevance` | Int | Score |
| `clarity` | Int | Score |
| `speakerCred` | Int | Score |
| `overall` | Int | Score |
| `notes` | String? | |

#### SpeakerComm
A communication sent to a speaker or attendee.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `cfpSubmissionId` | String? | FK to CfpSubmission |
| `recipientEmail` | String | |
| `recipientName` | String | |
| `commType` | SpeakerCommType | Template identifier |
| `channel` | CommChannel | Default `EMAIL` |
| `subject` | String? | |
| `body` | String | HTML content |
| `status` | CommStatus | Default `PENDING` |
| `sentAt` | DateTime? | |
| `openedAt` | DateTime? | |
| `scheduledFor` | DateTime? | For future sends (processed by cron) |
| `triggeredBy` | String? | |

#### Track
A conference track (e.g. "Engineering", "Design").

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `roomId` | String? | FK to Room (default room for this track) |
| `name` | String | |
| `description` | String? | |
| `color` | String? | Hex color for UI |

#### Session
A scheduled session within an event.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `trackId` | String? | FK to Track |
| `roomId` | String? | FK to Room |
| `title` | String | |
| `description` | String? | |
| `speakerName`, `speakerBio`, `speakerPhoto` | String? | Denormalized speaker info |
| `speakerXHandle`, `speakerLinkedin` | String? | |
| `startTime`, `endTime` | DateTime | |
| `capacityOverride` | Int? | Override room capacity for this session |
| `sessionType` | SessionType | Default `TALK` |
| `slidesUrl`, `recordingUrl` | String? | |
| `isPublished` | Boolean | Default `false` |

**Relations**: optionally linked from `CfpSubmission`, has one optional `VirtualSession`.

#### SponsorTier
Defines sponsorship levels (e.g. Gold, Silver, Bronze).

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `name` | String | |
| `price` | Int | In cents |
| `benefits` | Json | Structured list of benefits |
| `maxSponsors` | Int? | |
| `logoSize` | String | e.g. "large", "medium", "small" |
| `boothIncluded` | Boolean | Default `false` |
| `ticketsIncluded` | Int | Default `0` |
| `displayOrder` | Int | Default `0` |

#### Sponsor
A sponsoring company (shared across events).

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `companyName` | String | |
| `website`, `logoUrl`, `description` | String? | |
| `contactName`, `contactEmail` | String | |
| `contactPhone` | String? | |
| `linkedinUrl`, `xHandle` | String? | |
| `clerkUserId` | String? | For portal access |

#### EventSponsor
A sponsor's participation in a specific event.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `sponsorId` | String | FK to Sponsor |
| `tierId` | String | FK to SponsorTier |
| `boothRoomId`, `boothNumber`, `boothLocation` | String? | Expo details |
| `logoUrl` | String? | Event-specific logo override |
| `customBenefits` | Json? | |
| `contractUrl` | String? | |
| `paid` | Boolean | Default `false` |
| `stripePaymentId` | String? | |
| `notes` | String? | |

**Relations**: has many `SponsorAsset`.

#### SponsorAsset
Assets uploaded by sponsors (logos, email ads, banners, etc.).

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventSponsorId` | String | FK to EventSponsor |
| `assetType` | SponsorAssetType | |
| `name` | String | |
| `fileUrl` | String? | |
| `htmlContent` | String? | For email ad HTML |
| `width`, `height` | Int? | Dimensions |
| `altText` | String? | |
| `isApproved` | Boolean | Default `false` |
| `notes` | String? | |

#### EspSync
Logs every ESP sync attempt.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `provider` | EspProvider | |
| `direction` | String | `"OUTBOUND"` or `"INBOUND"` |
| `recordType` | String | e.g. `"REGISTRATION"` or `"VIRTUAL_REGISTRATION"` |
| `recordId` | String | |
| `espContactId` | String? | External ID in ESP |
| `status` | String | `"SUCCESS"` or `"FAILED"` |
| `errorMessage` | String? | |

#### PromoterReport
Generated reports stored with token-gated access.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `promoterName`, `promoterEmail` | String | Recipient |
| `reportData` | Json | Full report payload |
| `reportType` | PromoterReportType | |
| `periodStart`, `periodEnd` | DateTime? | |
| `generatedAt` | DateTime | |
| `sentAt` | DateTime? | |
| `token` | String | Unique, used for URL-based access |

#### SupportChat
An AI support conversation.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `sessionId` | String | Unique session identifier |
| `visitorEmail`, `visitorName` | String? | |
| `escalated` | Boolean | Default `false` |
| `escalatedAt` | DateTime? | |
| `resolvedAt` | DateTime? | |
| `topic` | String? | AI-classified topic |
| `sentiment` | String? | `"positive"`, `"neutral"`, `"negative"` |

**Relations**: has many `SupportMessage`.

#### SupportMessage
Individual messages within a support chat.

| Field | Type | Notes |
|---|---|---|
| `chatId` | String | FK to SupportChat |
| `role` | MessageRole | `USER`, `ASSISTANT`, or `SYSTEM` |
| `content` | String | |

#### FaqItem
FAQ entries that feed the AI agent's knowledge base and are displayed publicly.

| Field | Type | Notes |
|---|---|---|
| `eventId` | String | FK to Event |
| `question` | String | |
| `answer` | String | |
| `category` | String? | |
| `isPublished` | Boolean | Default `true` |
| `displayOrder` | Int | Default `0` |

#### ApiKey
API keys for REST endpoint access.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String? | Null = access all events |
| `name` | String | Human-readable label |
| `keyHash` | String | bcrypt hash (unique) |
| `keyPrefix` | String | First 12 chars for identification |
| `scopes` | String[] | List of granted scopes |
| `lastUsedAt` | DateTime? | |
| `expiresAt` | DateTime? | Null = never expires |
| `isActive` | Boolean | Default `true` |
| `createdBy` | String | Clerk user ID |

#### NetworkingProfile
Attendee networking directory profile.

| Field | Type | Notes |
|---|---|---|
| `eventId` | String | FK to Event |
| `clerkUserId` | String | |
| `firstName`, `lastName`, `email` | String | |
| `organization`, `jobTitle`, `bio` | String? | |
| `photoUrl` | String? | |
| `linkedinUrl`, `xHandle`, `websiteUrl` | String? | |
| `lookingFor` | String? | What they want from networking |
| `offering` | String? | What they can offer |
| `isOptedIn` | Boolean | Default `true` |
| `isVisible` | Boolean | Default `true` |

Unique constraint: `[eventId, clerkUserId]`.

#### VirtualSession
Links a session to a webinar platform.

| Field | Type | Notes |
|---|---|---|
| `sessionId` | String | Unique FK to Session |
| `provider` | WebinarProvider | |
| `externalId` | String? | ID in the external platform |
| `joinUrl`, `hostUrl`, `registrationUrl` | String? | |
| `streamKey`, `streamUrl` | String? | For RTMP streaming |
| `youtubeVideoId`, `youtubeStreamKey` | String? | YouTube-specific |
| `recordingUrl` | String? | |
| `status` | VirtualSessionStatus | Default `SCHEDULED` |
| `attendeeCount`, `peakConcurrent`, `avgWatchTime` | Int? | Analytics |

**Relations**: has many `VirtualRegistration`.

#### VirtualRegistration
Tracks virtual attendees for a specific virtual session.

| Field | Type | Notes |
|---|---|---|
| `virtualSessionId` | String | FK to VirtualSession |
| `registrationId` | String? | FK to Registration (if also registered in-person) |
| `firstName`, `lastName`, `email` | String | |
| `organization` | String? | |
| `joinedAt`, `leftAt` | DateTime? | |
| `watchTimeSeconds` | Int? | |
| `externalId` | String? | ID in webinar platform |
| `espSynced` | Boolean | Default `false` |

#### Volunteer

| Field | Type | Notes |
|---|---|---|
| `eventId` | String | FK to Event |
| `clerkUserId` | String? | |
| `firstName`, `lastName`, `email` | String | |
| `phone` | String? | |
| `organization` | String? | |
| `tshirtSize`, `dietaryNeeds` | String? | |
| `emergencyContact`, `emergencyPhone` | String? | |
| `availability` | Json? | e.g. `{ "day1": ["morning", "afternoon"] }` |
| `skills` | String[] | e.g. `["registration", "av_support"]` |
| `preferredRoles` | String[] | |
| `assignedRole`, `assignedShift` | String? | |
| `status` | VolunteerStatus | Default `APPLIED` |
| `notes` | String? | |
| `checkedInAt` | DateTime? | |
| `mondayItemId` | String? | Monday.com item ID |

Unique constraint: `[eventId, email]`.

#### MondaySync
Tracks sync state between Conference OS records and Monday.com items.

| Field | Type | Notes |
|---|---|---|
| `eventId` | String | FK to Event |
| `boardId` | String | Monday.com board ID |
| `boardName` | String? | |
| `syncType` | MondaySyncType | |
| `recordType` | String | e.g. `"volunteer"`, `"registration"` |
| `recordId` | String | Conference OS record ID |
| `mondayItemId` | String | Monday.com item ID |
| `lastSyncedAt` | DateTime | |
| `status` | String | `"synced"`, `"failed"`, `"pending"` |
| `errorMessage` | String? | |
| `direction` | String | `"push"`, `"pull"`, `"bidirectional"` |

#### AuditLog
Records sensitive admin actions.

| Field | Type | Notes |
|---|---|---|
| `eventId` | String? | FK to Event |
| `action` | String | e.g. `"EMAIL_BLAST"`, `"SCHOLARSHIP_APPROVED"` |
| `performedBy` | String | Clerk user ID |
| `targetType` | String? | e.g. `"registration"`, `"volunteer"` |
| `targetId` | String? | |
| `details` | String? | JSON string with additional context |
| `ipAddress` | String? | |

Indexes: `[eventId, createdAt]`, `[performedBy]`.

---

## 3. Authentication & Authorization

### Clerk Integration

Clerk provides the authentication layer. Users sign in via Clerk's hosted UI components. The Clerk publishable key and secret key are configured via environment variables:

```
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
CLERK_SECRET_KEY=
```

### Role System

Roles are stored in Clerk's `publicMetadata.role` field. The six roles are:

| Role | Access |
|---|---|
| `admin` | Full access to admin panel, all server actions, API key management |
| `speaker` | Speaker portal access |
| `sponsor` | Sponsor portal access |
| `attendee` | Default role for all users, public pages + registration |
| `reviewer` | CFP review scoring (can use `submitCfpScore` action) |
| `promoter` | Report access |

Role checking is done via `requireRole()` in `src/lib/auth.ts`:

```typescript
export async function requireRole(roles: UserRole[]) {
  const user = await getAuthUser();
  if (!user) throw new Error("Unauthorized");
  if (!roles.includes(user.role)) throw new Error("Forbidden");
  return user;
}
```

### Middleware Configuration

The middleware (`src/middleware.ts`) uses Clerk's `createRouteMatcher` to define protected and public routes.

**Protected routes** (require Clerk sign-in):
- `/admin(.*)`
- `/speaker(.*)`
- `/sponsor(.*)`

**Explicitly public routes** (no auth required):
- `/` (home)
- `/api/v1(.*)` (uses API key auth instead)
- `/api/support/chat`
- `/api/webhooks/stripe`
- `/api/docs`
- `/reports/(.*)` (token-gated)
- `/checkin/(.*)` (kiosk mode)
- `/(.*)/tickets`, `/(.*)/schedule`, `/(.*)/cfp`, `/(.*)/scholarships(.*)`, `/(.*)/policies(.*)`, `/(.*)/networking`, `/(.*)/register`, `/(.*)/watch(.*)`

### API Key Auth for REST Endpoints

All `/api/v1/*` endpoints use Bearer token authentication. The system is defined in `src/lib/api-auth.ts`.

**Key format**: `cos_<64 hex chars>` (prefix: `cos_`)

**How it works**:
1. Extract the token from the `Authorization: Bearer <token>` header.
2. Use the token prefix to select active candidate keys.
3. Verify the token against each candidate's bcrypt `keyHash`.
4. Check `isActive`, expiration, and required scope.
5. Update `lastUsedAt` on successful use.

**Available scopes**:
| Scope | Description |
|---|---|
| `events:read` | Read event details and stats |
| `events:write` | Create/update events, trigger ESP sync |
| `registrations:read` | List/export registrations |
| `registrations:write` | Create manual registrations |
| `scholarships:read` | List scholarships |
| `scholarships:write` | Create scholarship applications |
| `cfp:read` | List CFP submissions, speakers |
| `cfp:write` | Create CFP submissions |
| `sessions:read` | List sessions |
| `sessions:write` | Create/update sessions |
| `rooms:read` | List rooms |
| `rooms:write` | Create rooms |
| `sponsors:read` | List sponsors |
| `sponsors:write` | Update sponsors |
| `comms:read` | List communications |
| `comms:write` | Send communications |
| `reports:read` | Generate and send reports |
| `faq:read` | List FAQ items |
| `faq:write` | Create/update FAQ items |
| `checkin:write` | Check in attendees via QR code |

API keys can be **event-scoped** (only access a single event) or **global** (`eventId: null`). The API enforces this -- if a key is event-scoped, requests for other events return 403.

---

## 4. Admin Panel

### Admin Pages

Organizer pages live under `src/app/(admin)/organizer/`. Event workspaces allow global admins, opted-in demo visitors, and active event members.

| # | Page | Path | Purpose |
|---|---|---|---|
| 1 | Events List | `/admin/events` | List all events, create new, duplicate, archive |
| 2 | New Event | `/admin/events/new` | Create event wizard |
| 3 | Event Settings | `/admin/events/[slug]/settings` | 10-tab event configuration |
| 4 | Registrations | `/admin/events/[slug]/registrations` | View/manage registrations, check-in, export |
| 5 | CFP Management | `/admin/events/[slug]/cfp` | Review submissions, change statuses |
| 6 | CFP Review | `/admin/events/[slug]/cfp/review` | Score submissions (also accessible to `reviewer` role) |
| 7 | Schedule Builder | `/admin/events/[slug]/schedule` | Create/edit sessions, assign rooms and tracks |
| 8 | Scholarships | `/admin/events/[slug]/scholarships` | Review/approve/deny scholarship applications |
| 9 | Sponsors | `/admin/events/[slug]/sponsors` | Manage sponsors, tiers, booth assignments |
| 10 | Communications | `/admin/events/[slug]/comms` | View comm log, resend failed comms, send blasts |
| 11 | ESP Integration | `/admin/events/[slug]/esp` | Configure ESP provider, view sync log, trigger sync |
| 12 | Reports | `/admin/events/[slug]/reports` | Generate and email reports |
| 13 | Support Chats | `/admin/events/[slug]/support` | View AI support conversations, escalated chats |
| 14 | Virtual Events | `/admin/events/[slug]/virtual` | Create virtual sessions, manage webinar links |
| 15 | Volunteers | `/admin/events/[slug]/volunteers` | Review/approve volunteer applications |
| 16 | Venues | `/admin/venues` | Manage venues and rooms (shared across events) |
| 17 | API Docs | `/admin/api-docs` | Interactive REST API documentation |

### Server Actions Reference

This action list is a historical design snapshot. Current organizer mutations
are colocated with their routes under `src/app/(admin)/organizer/`; inspect the
relevant `actions.ts` and the authorization helpers it calls before changing a
workflow.

**Events:**
| Action | Signature | Description |
|---|---|---|
| `createEvent` | `(formData: FormData)` | Create a new event |
| `updateEvent` | `(eventId: string, formData: FormData)` | Update event fields |
| `deleteEvent` | `(eventId: string)` | Delete an event |
| `duplicateEvent` | `(eventId: string)` | Copy event with ticket types and tracks |
| `archiveEvent` | `(eventId: string)` | Set status to COMPLETED |

**Ticket Types:**
| Action | Signature | Description |
|---|---|---|
| `createTicketType` | `(eventId, formData)` | Create ticket type |
| `updateTicketType` | `(ticketId, formData)` | Update ticket type |
| `deleteTicketType` | `(ticketId)` | Delete ticket type |

**Venues & Rooms:**
| Action | Signature | Description |
|---|---|---|
| `createVenue` | `(formData)` | Create venue |
| `updateVenue` | `(venueId, formData)` | Update venue |
| `deleteVenue` | `(venueId)` | Delete venue |
| `createRoom` | `(venueId, formData)` | Create room in venue |
| `updateRoom` | `(roomId, formData)` | Update room |
| `deleteRoom` | `(roomId)` | Delete room |

**Scholarships:**
| Action | Signature | Description |
|---|---|---|
| `approveScholarship` | `(applicationId)` | Approve application |
| `denyScholarship` | `(applicationId)` | Deny application |
| `bulkUpdateScholarships` | `(applicationIds[], status)` | Bulk approve/deny |

**CFP:**
| Action | Signature | Description |
|---|---|---|
| `updateCfpStatus` | `(submissionId, status)` | Change CFP submission status |
| `submitCfpScore` | `(formData)` | Score a submission (admin or reviewer) |

**Schedule:**
| Action | Signature | Description |
|---|---|---|
| `createSession` | `(eventId, formData)` | Create session |
| `updateSession` | `(sessionId, formData)` | Update session |
| `deleteSession` | `(sessionId)` | Delete session |

**Sponsors:**
| Action | Signature | Description |
|---|---|---|
| `createEventSponsor` | `(eventId, formData)` | Add sponsor to event (creates Sponsor record if needed) |
| `deleteEventSponsor` | `(eventSponsorId)` | Remove sponsor from event |

**Registrations:**
| Action | Signature | Description |
|---|---|---|
| `updateRegistrationStatus` | `(registrationId, status)` | Change registration status |

**Tracks:**
| Action | Signature | Description |
|---|---|---|
| `createTrack` | `(eventId, formData)` | Create a track |

**Policies:**
| Action | Signature | Description |
|---|---|---|
| `createCustomPolicy` | `(eventId, formData)` | Create custom policy |
| `updateCustomPolicy` | `(policyId, formData)` | Update custom policy |
| `deleteCustomPolicy` | `(policyId)` | Delete custom policy |

**API Keys:**
| Action | Signature | Description |
|---|---|---|
| `createApiKey` | `(eventId, formData)` | Generate new API key. Returns the raw key (shown once). |
| `revokeApiKey` | `(keyId)` | Deactivate an API key |

**ESP:**
| Action | Signature | Description |
|---|---|---|
| `triggerEspSync` | `(eventId)` | Queue a bulk ESP sync |

**Reports:**
| Action | Signature | Description |
|---|---|---|
| `generateReport` | `(eventId, formData)` | Generate and store a report |

**Virtual Sessions:**
| Action | Signature | Description |
|---|---|---|
| `createVirtualSession` | `(formData)` | Create virtual session |
| `deleteVirtualSession` | `(virtualSessionId)` | Delete virtual session |

**Communications:**
| Action | Signature | Description |
|---|---|---|
| `resendComm` | `(commId)` | Reset a failed/sent comm to PENDING for retry |
| `sendEmailBlast` | `(eventId, subject, body, recipientGroup)` | Send email to all/speakers/sponsors/volunteers/attendees |
| `sendIndividualEmail` | `(to, subject, body)` | Send a single email |
| `sendSmsBlast` | `(eventId, message, recipientGroup)` | Send SMS to volunteers/attendees |

**Volunteers:**
| Action | Signature | Description |
|---|---|---|
| `approveVolunteer` | `(volunteerId)` | Approve volunteer |
| `declineVolunteer` | `(volunteerId)` | Decline volunteer |

**Image Generation:**
| Action | Signature | Description |
|---|---|---|
| `generateImage` | `(prompt)` | Generate image via Nano Banana |

**Monday.com:**
| Action | Signature | Description |
|---|---|---|
| `syncToMonday` | `(eventId, recordType)` | Sync volunteers or registrations to Monday.com |

### Event Settings Tabs

The event settings page (`/admin/events/[slug]/settings`) provides 10 tabs:

1. **General** -- Name, slug, description, dates, status, format, capacity
2. **Venue** -- Assign venue, view rooms
3. **Branding** -- Banner URL, website URL, social handles, hashtag
4. **Ticketing** -- Manage ticket types, toggle ticket sales
5. **CFP** -- Toggle CFP open/closed, set close date
6. **Scholarships** -- Toggle scholarship applications
7. **AI Agent** -- Enable/disable, set agent name and custom context
8. **ESP** -- Select provider, set list ID, enable/disable sync
9. **Policies** -- Code of conduct, refund policy, privacy policy, photo policy, accessibility policy, custom policies
10. **Integrations** -- Monday.com board ID / API key, webinar provider config

---

## 5. Public Pages

These current public routes have matching pages under `src/app/(public)/`; some require a session.

| Page | Path | Description |
|---|---|---|
| Event Landing | `/events/[eventSlug]` | Event overview with description, dates, venue, sponsors |
| Registration | `/events/[eventSlug]/register` | Registration form (Clerk sign-in + ticket selection) |
| Schedule | `/events/[eventSlug]/schedule` | Published sessions, filterable by track/room/day |
| CFP Wizard | `/events/[eventSlug]/cfp` | Multi-step Call for Papers submission form |
| Scholarships | `/events/[eventSlug]/scholarships` | Scholarship program info |
| Scholarship Application | `/events/[eventSlug]/scholarships/apply` | Scholarship application form |
| Volunteers | `/events/[eventSlug]/volunteers` | Volunteer application form |
| Policies | `/events/[eventSlug]/policies/[policyKey]` | Individual policy pages |

**Additional standalone pages:**
| Page | Path | Description |
|---|---|---|
| Check-in Kiosk | `/checkin/[eventSlug]` | QR code scanner for on-site check-in |
| Report Viewer | `/reports/[token]` | Token-gated report page (no auth needed, just the token) |

---

## 6. Speaker & Sponsor Portals

### Speaker Portal

**Path:** `/speaker/[slug]`
**Auth:** Requires Clerk sign-in (any role).

The speaker portal provides accepted speakers with:
- Session details (room, time, track)
- Slide upload capability
- Bio and photo editing
- Social sharing templates (pre-written X and LinkedIn posts)
- Communication history (all comms sent to the speaker)
- Event logistics (venue info, parking, Wi-Fi, AV setup)
- Attendance confirmation workflow

### Sponsor Portal

**Path:** `/sponsor/[slug]`
**Auth:** Requires Clerk sign-in (any role, matched by `clerkUserId` on the Sponsor record).

The sponsor portal provides:
- Tier details and benefits
- Booth assignment info (room, number, location)
- Asset upload (logos, email ads, banners, booth graphics, videos, documents)
- Asset approval status tracking
- Invoice / payment status
- Attendee count and event stats (limited view)
- Contact information management

---

## 6b. MCP CRM tools (#880)

JSON-RPC endpoint: `POST /api/mcp` (see [docs/MCP-RBAC.md](docs/MCP-RBAC.md)).
CRM tools require **Event Administrator** (or higher) / Clerk `mcpAdmin`.
Handlers are thin wrappers over `src/lib/crm/local.ts`.

| Tool | Access | Notes |
|---|---|---|
| `crm_search_contacts` | read | Event contacts; optional `includeHistory` |
| `crm_get_contact_history` | read | Cross-event role spine for a `contactId` |
| `crm_list_pipeline` | read | Deals: stage, amountCents, paid, tier |
| `crm_get_subject` | read | Notes / tasks / tags / timeline |
| `crm_list_support_cases` | read | Degrades if SupportCase models absent |
| `crm_unrenewed_sponsors` | read | Prior-year sponsors missing from target year |
| `crm_add_note` | write | **dryRun default true** |
| `crm_create_task` | write | **dryRun default true** |
| `crm_set_pipeline_stage` | write | **dryRun default true** |
| `crm_add_tag` | write | **dryRun default true** |

Worked agent prompt: *“Which 2025 sponsors haven't renewed for 2026?”* →
`crm_unrenewed_sponsors` with `priorYear: 2025`, `targetYear: 2026`.

---

## 7. REST API Reference

Base URL: `/api/v1`

All endpoints require a Bearer token in the `Authorization` header. Keys are managed in the admin panel.

### Response Format

All API responses follow a consistent envelope:

```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "page": 1,
    "perPage": 20,
    "total": 150,
    "hasMore": true
  },
  "error": null
}
```

Error responses:

```json
{
  "success": false,
  "data": null,
  "meta": {
    "code": "MACHINE_READABLE_CODE"
  },
  "error": "Human-readable error message"
}
```

`meta` remains `null` for endpoints that do not expose a machine-readable
error code. Clients should use the HTTP status and `meta.code` when present;
`error` is intended for people and may be reworded.

### Pagination, Sort & Filter

All list endpoints support:

| Parameter | Type | Default | Description |
|---|---|---|---|
| `page` | Int | `1` | Page number (1-indexed) |
| `perPage` | Int | `20` | Items per page (max 100) |
| `sortBy` | String | varies | Field to sort by |
| `sortDir` | String | varies | `"asc"` or `"desc"` |
| `search` | String | -- | Full-text search across relevant fields |

Additional filters vary by resource and are documented per-endpoint below.

---

### Events API

#### `GET /api/v1/events`
List events. **Scope:** `events:read`

| Filter | Description |
|---|---|
| `status` | Filter by EventStatus |

Default sort: `startDate` asc.

#### `POST /api/v1/events`
Create an event. **Scope:** `events:write`

Required fields: `name`, `slug`, `startDate`, `endDate`.

Optional fields: `description`, `venueId`, `status`, `totalCapacity`, `eventFormat`, `bannerUrl`, `websiteUrl`, `xHandle`, `linkedinUrl`, `hashtag`, `agentName`, `agentContext`, `codeOfConduct`, `refundPolicy`, `privacyPolicy`, `photoPolicy`, `accessibilityPolicy`.

#### `GET /api/v1/events/[slug]`
Get single event with venue, ticket types, tracks, and policies. **Scope:** `events:read`

#### `PATCH /api/v1/events/[slug]`
Update event fields. **Scope:** `events:write`

Send only the fields you want to change.

---

### Registrations API

#### `GET /api/v1/events/[slug]/registrations`
List registrations. **Scope:** `registrations:read`

| Filter | Description |
|---|---|
| `status` | RegistrationStatus |
| `ticketType` | Ticket type ID |
| `checkedIn` | `"true"` or `"false"` |
| `search` | Search by name, email, organization |

Default sort: `createdAt` desc.

**Example:**
```bash
curl -H "Authorization: Bearer cos_abc123..." \
  "https://your-app.vercel.app/api/v1/events/my-conf/registrations?page=1&perPage=50&status=CONFIRMED&search=acme"
```

#### `POST /api/v1/events/[slug]/registrations`
Create a manual registration. **Scope:** `registrations:write`

Required: `ticketTypeId`, `firstName`, `lastName`, `email`.
Optional: `clerkUserId`, `organization`, `jobTitle`, `xHandle`, `linkedinUrl`,
`status`, `isScholarship`.

`status` defaults to `CONFIRMED`. This endpoint accepts `PENDING`, `CONFIRMED`,
or `CANCELLED`.

- `PENDING` and `CONFIRMED` reserve inventory. The API checks both ticket-type
  and total event capacity inside the same retrying serializable transaction
  used by public registration.
- `PENDING` is a temporary inventory hold with a server-managed expiration; it
  is not a permanent import queue. POST and GET responses expose the expiration
  as the ISO 8601 `inventoryExpiresAt` timestamp (`null` for other statuses).
- `CANCELLED` can be imported without consuming inventory.
- `GROUP_RESERVED` must be created through the group registration workflow so
  its order and seat records stay linked. `CHECKED_IN` must be created through
  the check-in endpoint so `checkin:write`, the status, and `checkInAt` remain
  consistent.
- API keys can create administrative registrations while public ticket sales
  are closed, but neither event-scoped nor global keys can override capacity.
  `capacityOverride` and `overrideCapacity` are rejected.

Successful creation returns HTTP 200 with `meta.created: true`. Capacity and
validation failures use these responses:

| HTTP | `meta.code` | Meaning |
|---|---|---|
| 400 | `INVALID_REQUEST` | Required fields are absent or the body is not an object |
| 400 | `INVALID_JSON` | Request body is malformed JSON |
| 400 | `INVALID_STATUS` | `status` is not a supported registration status |
| 400 | `STATUS_REQUIRES_WORKFLOW` | Status must be created through the group or check-in workflow |
| 400 | `INVALID_TICKET_TYPE` or `TICKET_NOT_FOUND` | Ticket type does not belong to the event |
| 400 | `CAPACITY_OVERRIDE_UNSUPPORTED` | A request attempted to override capacity |
| 404 | `EVENT_NOT_FOUND` | Event slug does not exist |
| 409 | `TICKET_SOLD_OUT` | Ticket-type capacity is exhausted |
| 409 | `EVENT_SOLD_OUT` | Total event capacity is exhausted |
| 503 | `INVENTORY_BUSY` | Concurrent inventory updates exhausted automatic retries; retry the request |

Capacity is derived from active registrations and holds; there is no mutable
ticket `sold` counter for API clients to update.

---

### Sessions API

#### `GET /api/v1/events/[slug]/sessions`
List sessions. **Scope:** `sessions:read`

| Filter | Description |
|---|---|
| `trackId` | Filter by track |
| `roomId` | Filter by room |
| `sessionType` | Filter by SessionType |
| `publishedOnly` | `"true"` to show only published sessions |

Default sort: `startTime` asc. Default perPage: 50.

#### `POST /api/v1/events/[slug]/sessions`
Create a session. **Scope:** `sessions:write`

Required: `title`, `startTime`, `endTime`.
Optional: `description`, `speakerName`, `roomId`, `trackId`, `sessionType`, `isPublished`, `cfpSubmissionId`.

---

### CFP API

#### `GET /api/v1/events/[slug]/cfp`
List CFP submissions. **Scope:** `cfp:read`

| Filter | Description |
|---|---|
| `status` | CfpStatus |
| `talkFormat` | TalkFormat |
| `talkLevel` | TalkLevel |
| `search` | Search by name, email, talk title, abstract |

Default sort: `createdAt` desc.

#### `POST /api/v1/events/[slug]/cfp`
Submit a CFP proposal. **Scope:** `cfp:write`

Required: `firstName`, `lastName`, `email`, `bio`, `talkTitle`, `talkAbstract`, `talkFormat`, `talkLevel`.

#### `GET /api/v1/events/[slug]/cfp/[id]`
Get a single CFP submission. **Scope:** `cfp:read`

#### `GET /api/v1/events/[slug]/cfp/stats`
Get CFP statistics (submission counts by status). **Scope:** `cfp:read`

---

### Speakers API

#### `GET /api/v1/events/[slug]/speakers`
List accepted/confirmed speakers. **Scope:** `cfp:read`

Returns CFP submissions with status `ACCEPTED` or `CONFIRMED`, including linked session details and room assignments. Default sort: `lastName` asc.

---

### Scholarships API

#### `GET /api/v1/events/[slug]/scholarships`
List scholarship applications. **Scope:** `scholarships:read`

| Filter | Description |
|---|---|
| `status` | ScholarshipStatus |
| `category` | ScholarshipCategory |
| `search` | Search by name, email, organization |

#### `POST /api/v1/events/[slug]/scholarships`
Submit a scholarship application. **Scope:** `scholarships:write`

Required: `firstName`, `lastName`, `email`, `category`, `careerSituation`, `whyAttending`.

#### `GET /api/v1/events/[slug]/scholarships/[id]`
Get a single scholarship application. **Scope:** `scholarships:read`

#### `GET /api/v1/events/[slug]/scholarships/stats`
Get scholarship statistics. **Scope:** `scholarships:read`

---

### Sponsors API

#### `GET /api/v1/events/[slug]/sponsors`
List event sponsors with tier info. **Scope:** `sponsors:read`

Default sort: `createdAt` desc.

#### `PATCH /api/v1/events/[slug]/sponsors`
Update an event sponsor. **Scope:** `sponsors:write`

Required: `eventSponsorId`. Optional: `tierId`, `paid`, `notes`.

---

### Rooms API

#### `GET /api/v1/events/[slug]/rooms`
List rooms for the event's venue (active rooms only). **Scope:** `rooms:read`

Includes session list for each room. Default sort: `name` asc.

#### `POST /api/v1/events/[slug]/rooms`
Create a room. **Scope:** `rooms:write`

Required: `name`, `capacity`. Optional: `roomType` (default `BREAKOUT`), `floor`, `isActive`.

#### `GET/PATCH/DELETE /api/v1/events/[slug]/rooms/[id]`
Individual room operations. **Scope:** `rooms:read` / `rooms:write`

---

### FAQ API

#### `GET /api/v1/events/[slug]/faq`
List FAQ items. **Scope:** `faq:read`

| Filter | Description |
|---|---|
| `category` | Filter by category |
| `publishedOnly` | `"true"` for published only |

Sorted by `displayOrder` asc.

#### `POST /api/v1/events/[slug]/faq`
Create a FAQ item. **Scope:** `faq:write`

Required: `question`, `answer`. Optional: `category`, `isPublished`, `displayOrder`.

#### `GET/PATCH/DELETE /api/v1/events/[slug]/faq/[id]`
Individual FAQ operations. **Scope:** `faq:read` / `faq:write`

---

### Comms API

#### `GET /api/v1/events/[slug]/comms`
List communications. **Scope:** `comms:read`

| Filter | Description |
|---|---|
| `commType` | SpeakerCommType |
| `status` | CommStatus |

#### `POST /api/v1/events/[slug]/comms/send`
Send communications. **Scope:** `comms:write`

**Single send:**
```json
{
  "commType": "CFP_ACCEPTED",
  "recipientEmail": "speaker@example.com",
  "recipientName": "Jane Doe",
  "cfpSubmissionId": "clxyz...",
  "variables": { "talkTitle": "My Talk" }
}
```

**Bulk send** (to all speakers with a given CFP status):
```json
{
  "commType": "LOGISTICS_REMINDER",
  "targetStatus": "CONFIRMED",
  "variables": {}
}
```

Response includes per-recipient results: `{ sent: 15, failed: 2, results: [...] }`.

---

### Reports API

#### `GET /api/v1/events/[slug]/reports`
Generate a report. **Scope:** `reports:read`

| Parameter | Description |
|---|---|
| `type` | Report type: `REGISTRATION_SUMMARY`, `TICKET_SALES`, `SCHOLARSHIP_SUMMARY`, `SPONSOR_SUMMARY`, `FULL_EVENT_REPORT`, `DAILY_UPDATE` |

#### `POST /api/v1/events/[slug]/reports`
Generate and email a report. **Scope:** `reports:read`

Required: `reportType`, `promoterName`, `promoterEmail`. Creates a `PromoterReport` record with a unique token and emails a link.

---

### Stats API

#### `GET /api/v1/events/[slug]/stats`
Full event statistics snapshot. **Scope:** `events:read`

Returns:
- `registrations` -- total, capacity, percent, by status, by ticket type
- `revenue` -- gross revenue, by ticket type
- `scholarshipFunnel` -- total, pending, approved, denied, registered
- `roomCapacities` -- per-room session counts
- `cfpCounts` -- submissions by status
- `checkInRate` -- percentage

---

### ESP Sync API

#### `GET /api/v1/events/[slug]/esp/sync`
View ESP sync status. **Scope:** `events:read`

Returns: `espEnabled`, `espProvider`, `espListId`, `unsyncedRegistrations` count, and paginated recent sync log.

#### `POST /api/v1/events/[slug]/esp/sync`
Trigger sync of unsynced registrations to the configured ESP. **Scope:** `events:write`

Returns: `{ synced: 10, failed: 2, total: 12 }`.

---

### Check-in API

#### `POST /api/v1/events/[slug]/checkin/[qrCode]`
Check in an attendee by QR code. **Scope:** `checkin:write`

Returns registration details and whether the attendee was already checked in. Handles cancelled registrations gracefully.

**Example response:**
```json
{
  "success": true,
  "data": {
    "alreadyCheckedIn": false,
    "checkedInAt": "2026-03-20T09:15:00Z",
    "registration": {
      "id": "clxyz...",
      "firstName": "Jane",
      "lastName": "Doe",
      "email": "jane@example.com",
      "ticketType": "General Admission",
      "isScholarship": false
    }
  }
}
```

---

### Registration Export API

#### `GET /api/v1/events/[slug]/registrations/export`
Export registrations as CSV. **Scope:** `registrations:read`

| Filter | Description |
|---|---|
| `status` | Filter by RegistrationStatus |

Returns a CSV file with columns: ID, First Name, Last Name, Email, Organization, Job Title, Ticket Type, Status, Checked In, Check-In Time, QR Code, Scholarship, Discount Code, Created At.

---

## 8. Integrations

### ESP Layer

**File:** `src/lib/esp/index.ts` + provider-specific files.

Conference OS provides a provider-agnostic ESP (Email Service Provider) integration layer that supports 7 backends:

| Provider | Enum Value | Class | Notes |
|---|---|---|---|
| Beehiiv | `BEEHIIV` | `BeehiivProvider` | Primary/recommended |
| Kit (ConvertKit) | `KIT` | `KitProvider` | |
| Mailchimp | `MAILCHIMP` | `MailchimpProvider` | |
| ActiveCampaign | `ACTIVECAMPAIGN` | `ActiveCampaignProvider` | |
| HubSpot | `HUBSPOT` | `HubSpotProvider` | |
| SendGrid | `SENDGRID` | `SendGridProvider` | |
| Custom Webhook | `CUSTOM` | `WebhookProvider` | POST to a URL you define |

**Common interface (`EspProviderInterface`):**
- `addContact(params)` -- Add a contact with tags and custom fields
- `updateContact(params)` -- Update tags and custom fields
- `applyTag(contactId, tag)` -- Add a tag
- `removeTag(contactId, tag)` -- Remove a tag
- `getContact(email)` -- Look up a contact

**Sync mechanism:** The `syncToEsp()` function wraps any ESP operation with:
- 3 retry attempts with exponential backoff (2s, 4s, 8s)
- Success/failure logging to the `EspSync` table
- Error message capture on final failure

ESP is configured per-event in the admin panel (Settings > ESP tab). Each registration can be independently synced via the `espSynced` flag.

### Webinar Providers

Current webinar-related helpers live in `src/lib/webinar-providers.ts`,
`src/lib/webinar-csv-import.ts`, and `src/lib/esp/`. The provider matrix below
is historical and must not be treated as an implemented API contract.

Supports virtual and hybrid events via:

| Provider | Enum Value | Class |
|---|---|---|
| Livestorm | `LIVESTORM` | `LivestormProvider` |
| Zoom | `ZOOM` | `ZoomProvider` |
| YouTube Live | `YOUTUBE_LIVE` | `YouTubeProvider` |
| StreamYard / Custom RTMP | `STREAMYARD`, `CUSTOM_RTMP` | `WebinarWebhookProvider` |

**Common interface (`WebinarProviderInterface`):**
- `createWebinar(params)` -- Create webinar, returns join/host URLs
- `updateWebinar(externalId, params)` -- Update details
- `deleteWebinar(externalId)` -- Delete
- `registerAttendee(externalId, attendee)` -- Register attendee, returns join URL
- `getAttendees(externalId)` -- List attendees with watch time
- `getRecording(externalId)` -- Get recording URL
- `getAnalytics(externalId)` -- Total registered, attended, peak concurrent, avg watch time

Virtual sessions are linked to regular sessions via the `VirtualSession` model. Attendance is tracked in `VirtualRegistration`.

### Monday.com Sync

The current `MondayAdapter` in `src/lib/crm/adapter.ts` makes env-gated push
calls to the Monday.com GraphQL API. Broader bidirectional items below remain
design notes unless reflected in current code.

Bidirectional sync with Monday.com boards via their GraphQL API.

**Capabilities:**
- **Push** volunteers to Monday.com (create/update items with email, status, phone, organization)
- **Push** registrations to Monday.com as CRM contacts
- **Pull** status updates from Monday.com back to Conference OS
- Get board structure (columns, groups)

**Historical per-event configuration:** `mondayBoardId` and `mondayApiKey` are not current `Event` fields. The adapter currently uses `MONDAY_API_TOKEN` and a board ID from integration configuration or `MONDAY_BOARD_ID`.

**Sync types:** `VOLUNTEERS`, `REGISTRATIONS`, `SPONSORS`, `CFP_SUBMISSIONS`, `TASKS`, `CRM_CONTACTS`.

### Twilio SMS

The current Twilio transport helper is `src/lib/twilio.ts`; inbound SMS is
handled by `src/app/api/webhooks/twilio/sms/route.ts`. The function list below
is historical and is not the current module interface.

Two functions:
- `sendSms({ to, body })` -- Send an immediate SMS
- `scheduleSmsReminder({ to, body, sendAt })` -- Schedule a future SMS via Twilio's scheduling API

Used by the `sendSmsBlast` server action for admin-initiated SMS to volunteers. Requires `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and optionally `TWILIO_MESSAGING_SERVICE_SID` for scheduled messages.

### Stripe Payments & Webhooks

**Webhook handler:** `src/app/api/webhooks/stripe/route.ts`

Handles three event types:

| Stripe Event | Action |
|---|---|
| `checkout.session.completed` | Confirms paid registrations, stores payment details, checks reservation-backed ticket and event occupancy, and tracks discount usage. Idempotent -- skips if already confirmed. |
| `charge.refunded` | Reconciles refund state; a full refund cancels the registration and releases its reservation-backed occupancy. |
| `payment_intent.payment_failed` | Logs the failure; the reservation remains pending until Checkout expiry so card retries can succeed. |

Webhook signature is verified using `stripe.webhooks.constructEvent` with `STRIPE_WEBHOOK_SECRET`.

Environment variables: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`.

### Support desk (email cases)

> Organizer UI #878; models + Resend inbound #877; workflows #879. This is
> **not** the AI chat (`SupportChat` / `/api/support/chat`). Cases are
> `SupportCase` — never “ticket” (ticketing is a separate domain).

| Piece | Location |
|---|---|
| Schema | `SupportQueue`, `SupportCase`, `SupportCaseMessage`, `QueueRoutingRule` |
| Organizer UI | `/organizer/events/[slug]/support` (queues, case list, case detail, settings) |
| Outbound reply | `src/lib/support/outbound.ts` via Resend (`In-Reply-To` / `References` + `[CASE-nnn]`) |
| Webhook | `POST /api/inbound-email` |
| Library | `src/lib/support/*` (inbound + UI helpers + workflows) |
| Inngest | `src/inngest/support-workflows.ts` (inbound event, SLA cron, idle cron) |
| Walkthrough | `docs/feature-walkthroughs/support-desk.md` |
| Operator runbooks | `docs/runbooks/support-inbound-setup.md`, `docs/runbooks/support-alerts.md` |
| Pipeline diagram | `docs/architecture-notes/support-inbound-pipeline.md` |

**Organizer flow (#878):** queue cards with open counts; case list filterable by status/assignee; case detail with full thread, reply box, status transitions (`OPEN` → `PENDING` → `RESOLVED` → `CLOSED`), assignee from event members, CRM sidebar. Settings: queues CRUD (SLA minutes, inbound address), priority-ordered routing rules. First outbound reply stamps `firstResponseAt`.

Default queues per event: Sponsors, Tickets, Partners, **General** (fallback), Speakers. Inbound HTML is always sanitized before admin render; attachments go to UploadThing by URL (no blobs in Postgres).

**Workflows (#879):** new-case Slack/Discord + optional owner email; SLA-breach cron (OPEN past `slaMinutes`, no `firstResponseAt`); per-queue auto-ack with loop guards; idle PENDING nudge/auto-close; keyword triggers as `EventIntegration` DATA (`integrationId = support-workflows`). AI suggested replies: F-38 (out of scope).

### Anthropic AI Agent

**File:** `src/lib/agent.ts`

Each event gets an AI support agent powered by Claude (claude-sonnet-4-20250514).

**How it works:**
1. A visitor sends a message to `/api/support/chat` with the event slug and a session ID.
2. The system loads the event's full context: FAQ items, published schedule, ticket types, venue info.
3. A system prompt is constructed with event-specific information and rules.
4. The last 20 messages of conversation history are sent to Claude.
5. If the response contains `[ESCALATE]`, the chat is marked as escalated.
6. Every 3 messages, a background classification call tags the chat with a topic and sentiment.

**Configurable per event:**
- `agentEnabled` -- Turn on/off
- `agentName` -- Default "Aiden"
- `agentContext` -- Free-text additional instructions

**Agent rules (built into system prompt):**
- Only answers questions about the event
- Never fabricates information
- Suggests contacting organizers for unknown answers
- Includes `[ESCALATE]` for frustrated users or questions requiring human judgment

### Nano Banana Image Generation

Used via the `generateImage` server action. Sends a prompt to `https://api.nanobanana.com/v1/images/generate` and returns a 1024x1024 image URL. Requires `NANO_BANANA_API_KEY`.

### UploadThing File Uploads

File upload service for speaker photos, sponsor logos, banners, and other assets. Requires `UPLOADTHING_SECRET` and `UPLOADTHING_APP_ID`.

### Beehiiv Newsletter Sync

Beehiiv is the recommended ESP provider. Beyond the standard ESP interface, it serves as the primary newsletter platform. Configured via `BEEHIIV_API_KEY` and `BEEHIIV_PUBLICATION_ID`.

### Resend Transactional Email

All transactional emails (comms, reports, blasts) are sent via Resend. Requires `RESEND_API_KEY`. The `sendEmail` function in `src/lib/resend.ts` is the single point for all outbound email.

---

## 9. Scheduled Jobs & Automation

Scheduled work uses Inngest functions registered through `src/app/api/inngest/route.ts`.
Vercel Cron calls `/api/meetup/sync` and `/api/meetup/recordings-sync`; both
routes also allow a manual authenticated trigger and verify the
`Authorization` bearer value against `CRON_SECRET`.
The removed `/api/comms/schedule`, `/api/reports/daily`, and `/api/comms/ticklers` routes remain unavailable.
Inngest covers other scheduled and background work.
See [`GETTING_STARTED.md`](./GETTING_STARTED.md) for local and hosted Inngest setup.

---

## 10. Deployment

### Vercel Deployment Steps

1. Push to the connected Git repository (or use `vercel deploy`).
2. Set all environment variables in the Vercel dashboard (see checklist below).
3. Keep the repository build command; do not replace it with a raw migration command.
4. Keep the Vercel Cron jobs for `/api/meetup/sync` and `/api/meetup/recordings-sync`, set `CRON_SECRET` for their authentication, and configure Inngest for the remaining scheduled and background work.
5. Set up Stripe webhook endpoint: `https://your-domain.vercel.app/api/webhooks/stripe`.
6. Configure Clerk URLs if using custom domains.

Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.

### Environment Variable Checklist

**Required (core):**
| Variable | Description |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key |
| `CLERK_SECRET_KEY` | Clerk secret key |
| `STRIPE_SECRET_KEY` | Stripe secret key |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe publishable key |
| `RESEND_API_KEY` | Resend API key for transactional email |
| `UPLOADTHING_SECRET` | UploadThing secret |
| `UPLOADTHING_APP_ID` | UploadThing app ID |
| `ANTHROPIC_API_KEY` | Anthropic API key for AI agent |
| `NEXT_PUBLIC_APP_URL` | Full app URL (e.g. `https://conference-os.com`) |
| `CRON_SECRET` | Secret for authenticating Vercel cron jobs |

**Optional (per integration):**
| Variable | Description |
|---|---|
| `BEEHIIV_API_KEY` | Beehiiv API key |
| `BEEHIIV_PUBLICATION_ID` | Beehiiv publication ID |
| `KIT_API_KEY`, `KIT_API_SECRET` | Kit (ConvertKit) credentials |
| `MAILCHIMP_API_KEY`, `MAILCHIMP_SERVER` | Mailchimp credentials |
| `ACTIVECAMPAIGN_URL`, `ACTIVECAMPAIGN_KEY` | ActiveCampaign credentials |
| `HUBSPOT_API_KEY` | HubSpot API key |
| `SENDGRID_API_KEY` | SendGrid API key |
| `LIVESTORM_API_KEY` | Livestorm API key |
| `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` | Zoom OAuth credentials |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | YouTube OAuth credentials |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Twilio credentials |
| `TWILIO_PHONE_NUMBER` | Twilio sending phone number |
| `TWILIO_MESSAGING_SERVICE_SID` | For scheduled SMS |
| `NANO_BANANA_API_KEY` | Nano Banana image generation |
| `ADMIN_EMAIL` | Fallback email for daily reports |

Historical note: `mondayBoardId` and `mondayApiKey` were proposed as per-event fields; they are not current `Event` fields or current configuration.

### Historical Subdomain Routing Example

This section records an unimplemented design where each event would get `event-slug.conference-os.com`.

This subdomain rewrite is a historical example, not current `next.config.ts` configuration.

```javascript
async rewrites() {
  return {
    beforeFiles: [
      {
        source: "/:path*",
        has: [
          {
            type: "host",
            value: "(?<slug>[^.]+)\\.(?:conference-os\\.com|localhost:3111)",
          },
        ],
        destination: "/:slug/:path*",
      },
    ],
  };
}
```

The proposal would rewrite `my-event.conference-os.com/tickets` to `/my-event/tickets` internally.

**Vercel setup:**
1. Add a wildcard domain `*.conference-os.com` in the Vercel project settings.
2. Set up a wildcard DNS CNAME record: `*.conference-os.com -> cname.vercel-dns.com`.

### Custom Domain Config

For individual event domains (e.g. `myconference2026.com`):

1. Add the custom domain in Vercel project settings.
2. Set up DNS A/CNAME records pointing to Vercel.
3. The historical proposal required a rewrite mapping the domain to the event slug; no such `next.config.ts` rewrite exists today.

---

## 11. Security

### Security Model Summary

Conference OS employs defense in depth across multiple layers:

1. **Authentication layer** -- Clerk handles user identity. Protected routes enforce sign-in via middleware.
2. **Authorization layer** -- Role-based access control via `requireRole()`. Every server action checks the caller's role.
3. **API layer** -- Scoped API keys with bcrypt hashing. Keys are event-scoped to prevent cross-tenant access.
4. **Webhook and job layer** -- Stripe webhooks use signature verification. Vercel Cron invokes `/api/meetup/sync` and `/api/meetup/recordings-sync`, which authenticate with `CRON_SECRET`; Inngest owns the remaining scheduled and background invocation.
5. **Data layer** -- Event-scoped queries ensure users only access their own data. API key event scoping is enforced at the query level.

### API Key Management

- **Generation**: Keys are generated from cryptographically random bytes with a `cos_` prefix. Only the bcrypt hash is stored in the database. The raw key is shown exactly once when created.
- **Prefix storage**: The first 12 characters are stored as `keyPrefix` for human identification without exposing the full key.
- **Scoping**: Keys can be scoped to a single event (`eventId` set) or global (`eventId: null`).
- **Expiration**: Optional `expiresAt` field. Expired keys are rejected at validation time.
- **Revocation**: Setting `isActive: false` immediately disables a key.
- **Usage tracking**: `lastUsedAt` is updated on every successful API call.

### Audit Logging

The `AuditLog` model tracks sensitive operations:

| Logged Actions | Details |
|---|---|
| `EMAIL_BLAST` | Recipient group, sent count, total count, subject |
| `SMS_BLAST` | Recipient group, sent count, total count |
| `SCHOLARSHIP_APPROVED` / `SCHOLARSHIP_DENIED` | Reviewer ID |

Audit logs include:
- `performedBy` -- Clerk user ID of the actor
- `eventId` -- Scoped to event
- `targetType` / `targetId` -- The affected record
- `details` -- JSON string with additional context
- `ipAddress` -- Optional

Indexed on `[eventId, createdAt]` and `[performedBy]` for efficient querying.

### Webhook Verification

**Stripe webhooks** (`/api/webhooks/stripe`):
- Reads the raw request body as text (not JSON).
- Extracts the `stripe-signature` header.
- Calls `stripe.webhooks.constructEvent(body, signature, STRIPE_WEBHOOK_SECRET)`.
- Returns 400 on signature mismatch.

The two Meetup sync routes listed in §9 are the current Vercel Cron surface;
Inngest dispatches other scheduled and background work.
Stripe webhook verification remains independent of that job system.
