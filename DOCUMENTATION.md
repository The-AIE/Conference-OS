# Conference OS Reference Documentation

> This noncanonical compatibility document retains a schema subset; obsolete architecture and runtime sections have been removed. Use [`docs/README.md`](./docs/README.md) for the documentation index, [`GETTING_STARTED.md`](./GETTING_STARTED.md) for setup, and [`prisma/schema.prisma`](./prisma/schema.prisma) for the complete data model. Executable code and committed configuration take precedence.

Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.

Event workspaces allow global admins, opted-in demo visitors, and active event members. The current `MondayAdapter` makes env-gated push calls to the Monday.com GraphQL API. Historical per-event configuration fields `mondayBoardId` and `mondayApiKey` are not current `Event` fields. The subdomain rewrite is a historical example, not current `next.config.ts` configuration.

### Authentication Flow

Vercel Cron invokes `/api/meetup/sync` and `/api/meetup/recordings-sync`; both authenticate with `CRON_SECRET`. Inngest invokes the remaining scheduled and background functions. The removed `/api/comms/schedule`, `/api/reports/daily`, and `/api/comms/ticklers` routes remain unavailable.

### Vercel Deployment Steps

Keep the `CRON_SECRET`-authenticated `/api/meetup/sync` and `/api/meetup/recordings-sync` Vercel Cron jobs configured. Inngest handles the remaining scheduled and background work.

### Security Model Summary

The `/api/meetup/sync` and `/api/meetup/recordings-sync` Vercel Cron routes authenticate with `CRON_SECRET`; Inngest dispatches the other scheduled and background work.

---

## Table of Contents

2. [Database Schema Reference](#2-database-schema-reference)
   - [Enums](#enums)
   - [Models](#models)

---

## 2. Database Schema Reference

### Enums

| Enum | Values |
|---|---|
| `RoomType` | `MAIN_STAGE`, `BREAKOUT`, `WORKSHOP`, `KEYNOTE`, `EXPO`, `NETWORKING`, `GREEN_ROOM`, `REGISTRATION` |
| `EventFormat` | `IN_PERSON`, `VIRTUAL`, `HYBRID` |
| `EspProvider` | `BEEHIIV`, `KIT`, `MAILCHIMP`, `ACTIVECAMPAIGN`, `HUBSPOT`, `SENDGRID`, `CUSTOM` |
| `ScholarshipCategory` | `UNDERREPRESENTED_IN_TECH`, `VETERAN`, `MILITARY_FAMILY`, `STUDENT`, `CAREER_TRANSITION`, `NONPROFIT_PARTNER` |
| `ScholarshipStatus` | `PENDING`, `APPROVED`, `DENIED`, `CODE_SENT`, `REGISTERED` |
| `TalkFormat` | `KEYNOTE`, `SESSION`, `LIGHTNING`, `WORKSHOP`, `PANEL` |
| `TalkLevel` | `BEGINNER`, `INTERMEDIATE`, `ADVANCED`, `ALL_LEVELS` |
| `CfpStatus` | `SUBMITTED`, `UNDER_REVIEW`, `ACCEPTED`, `DECLINED`, `WAITLISTED`, `WITHDRAWN`, `CONFIRMED`, `NO_SHOW` |
| `SpeakerCommType` | `CFP_RECEIVED`, `CFP_UNDER_REVIEW`, `CFP_ACCEPTED`, `CFP_DECLINED`, `CFP_WAITLISTED`, `CONFIRM_ATTENDANCE`, `SESSION_DETAILS`, `LOGISTICS_REMINDER`, `TALK_PREP_CHECKLIST`, `SLIDE_SUBMISSION_REMINDER`, `FINAL_BRIEFING`, `DAY_BEFORE_REMINDER`, `MORNING_OF`, `POST_EVENT_THANKYOU`, `RECORDING_AVAILABLE`, `NEXT_CFP_INVITE`, `CUSTOM` |
| `CommStatus` | `PENDING`, `SCHEDULED`, `SENT`, `DELIVERED`, `OPENED`, `CLICKED`, `BOUNCED`, `FAILED` |
| `SessionType` | `TALK`, `KEYNOTE`, `WORKSHOP`, `PANEL`, `BREAK`, `LUNCH`, `NETWORKING`, `LIGHTNING` |
| `PromoterReportType` | `REGISTRATION_SUMMARY`, `TICKET_SALES`, `SCHOLARSHIP_SUMMARY`, `SPONSOR_SUMMARY`, `FULL_EVENT_REPORT`, `DAILY_UPDATE` |
| `MessageRole` | `USER`, `ASSISTANT`, `SYSTEM` |
| `VirtualSessionStatus` | `SCHEDULED`, `LIVE`, `ENDED`, `CANCELLED` |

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
| `codeOfConduct` | String? | Markdown/HTML |
| `refundPolicy` | String? | |
| `privacyPolicy` | String? | |
| `photoPolicy` | String? | |
| `accessibilityPolicy` | String? | |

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
| `isScholarship` | Boolean | Scholarship ticket type |
| `isComped` | Boolean | Complimentary ticket |
| `isVirtual` | Boolean | Virtual-only ticket |
| `saleStartsAt` | DateTime? | |
| `saleEndsAt` | DateTime? | |

#### Registration
An individual attendee registration.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `ticketTypeId` | String | FK to TicketType |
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
| `reviewNotes` | String? | |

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

#### EspSync
Logs every ESP sync attempt.

| Field | Type | Notes |
|---|---|---|
| `id` | String (CUID) | Primary key |
| `eventId` | String | FK to Event |
| `provider` | EspProvider | |
| `recordId` | String | |
| `espContactId` | String? | External ID in ESP |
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
| `keyPrefix` | String | First 12 chars for identification |
| `scopes` | String[] | List of granted scopes |
| `lastUsedAt` | DateTime? | |
| `expiresAt` | DateTime? | Null = never expires |
| `isActive` | Boolean | Default `true` |
| `createdBy` | String | Clerk user ID |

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
