# Conference OS — Reference Documentation

> ## ⚠️ This document is stale and is NOT canonical
>
> **Last updated 2026-03-19 — over 1,000 commits ago.** It was previously
> self-titled "Canonical"; it is not. [`docs/README.md`](./docs/README.md) is the
> index and the tiebreaker, and **executable code outranks this file on every
> question.**
>
> Verified wrong as of 2026-07-27:
> - Documents admin pages under `src/app/(admin)/admin/` — **that directory does
>   not exist.** The real surface is `src/app/(admin)/organizer/`; `/admin`
>   308-redirects (`next.config.ts`).
> - Documents a `NetworkingProfile` model with **zero matches** in
>   `prisma/schema.prisma`.
> - Documents **seven REST endpoint families with no route handler**, plus
>   `/api/comms/schedule` and `/api/reports/daily`, which do not exist.
> - Quotes a `vercel.json` cron block verbatim — `vercel.json` has no `crons`
>   key. Scheduled work runs on Inngest.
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
      (admin)/admin/       # Protected admin panel (Clerk auth required)
      (portals)/
        speaker/[slug]/    # Speaker portal
        sponsor/[slug]/    # Sponsor portal
      (public)/[eventSlug]/ # Public event pages
      api/
        v1/                # REST API (API key auth)
        webhooks/stripe/   # Stripe webhook handler
        comms/schedule/    # Cron: scheduled comms
        reports/daily/     # Cron: daily reports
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

1. **Browser sessions** -- Clerk handles sign-in/sign-up. Middleware (`src/middleware.ts`) protects `/admin`, `/speaker`, and `/sponsor` routes. Public routes and API routes are explicitly excluded from Clerk protection.
2. **REST API** -- Every `/api/v1/*` endpoint validates a Bearer token via `validateApiKey()`. The token is SHA-256 hashed and matched against the `ApiKey` table. Scopes are checked per-endpoint.
3. **Cron endpoints** -- Protected by `CRON_SECRET` compared using `crypto.timingSafeEqual`.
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
| `sold` | Int | Default `0`, incremented on purchase |
| `isScholarship` | Boolean | Scholarship ticket type |
| `isComped` | Boolean | Complimentary ticket |
| `isVirtual` | Boolean | Virtual-only ticket |
| `saleStartsAt` | DateTime? | |
| `saleEndsAt` | DateTime? | |
| `espTagId` | String? | Tag applied in ESP on purchase |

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
| `reviewedBy` | String? | Clerk user ID of reviewer |
| `reviewNotes` | String? | |
| `discountCodeId` | String? | FK to DiscountCode (assigned on approval) |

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
| `direction` | String | `"push"` or `"pull"` |
| `recordType` | String | e.g. `"registration"` |
| `recordId` | String | |
| `espContactId` | String? | External ID in ESP |
| `status` | String | `"success"` or `"failed"` |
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
| `keyHash` | String | SHA-256 hash (unique) |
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

The remaining stale sections were removed as the first size-bounded step toward
removing this superseded document. Use the current sources linked at the top of
the file instead.
