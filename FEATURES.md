# Conference OS — Feature List

> **A comprehensive, open source conference management platform (AGPL-3.0-or-later)**
>
> ## ⚠️ Stale — last updated 2026-03-19, over 1,000 commits ago
>
> This list describes the **intended** product, not reliably the shipped one. It
> both omits features that shipped since March and describes features that have
> no schema backing — the networking-directory section documents a
> `NetworkingProfile` model with **zero matches** in `prisma/schema.prisma`.
>
> This file is why the `conferenceos-website` repo had to audit 862 commits to
> establish what actually shipped. Do not quote it in marketing copy or a
> customer-facing answer without checking the code.
>
> Backlog item **B-6** and issue **#776** track regenerating this from the code.
> Until then, [`docs/README.md`](./docs/README.md) is the tiebreaker.

---

## Core Platform

| Feature | Description |
|---------|-------------|
| **Multi-Event Support** | Manage multiple conferences from a single instance with per-event configuration |
| **Role-Based Access** | Six roles — Admin, Speaker, Sponsor, Attendee, Reviewer, Promoter — powered by Clerk |
| **Event Lifecycle** | Full lifecycle management: Draft → Coming Soon → Published → Completed → Cancelled |
| **Responsive Design** | Mobile-first, fully responsive on all screen sizes (375px–1440px+) |
| **Dark Mode Ready** | Supports light/dark color schemes via Tailwind CSS |
| **Contextual Help** | Route-aware, accessible help panels reuse version-matched guides in `docs/user/` for organizers, attendees, speakers, sponsors, reviewers, and promoters |

---

## Contextual Help Coverage

- [x] Organizer event setup, venue, and event-list pages
- [x] Event settings, readiness, program/CFP, registration/event-day, messaging/integration, sponsorship, and reporting feature groups
- [x] Organizer docs/API help on the implemented `/organizer/docs` route (not the dead `/organizer/api-docs` path)
- [x] Public event information, policies, registration, scholarships, schedule/session, speaker/CFP, and sponsor feature groups
- [x] Attendee profile/event discovery, speaker and sponsor route families, and exact reviewer and promoter role-home guidance
- [x] Always-visible field hints for CFP scoring, ticket sale windows, and broadcast audiences
- [x] Stable guide anchors, keyboard focus containment, Escape dismissal, focus restoration, loading/error announcements, and full-guide links
- [x] Auth, setup, marketing, help-library, and unregistered reviewer/promoter subpaths intentionally omit the trigger because they have no operational feature context

---

## Event Setup & Configuration

| Feature | Description |
|---------|-------------|
| **Event Creation Wizard** | Create events with name, slug, dates, venue, format, and capacity |
| **Event Formats** | In-Person, Virtual, and Hybrid event support |
| **Custom Policies** | Code of Conduct, Refund Policy, Privacy Policy, Photo Policy, Accessibility Policy, plus unlimited custom policies |
| **FAQ Management** | Categorized FAQ items with display ordering and publish toggles |
| **Branding** | Upload event logo (SVG) and icon/favicon per event |
| **Custom 404 Page** | Branded not-found page with navigation back to home or events |
| **Dynamic Sitemap** | Auto-generated `sitemap.xml` for all published events and their sub-pages |
| **Dynamic Favicon** | Per-event favicon served via route handler from uploaded icon |

---

## Themes & Visual Identity

| Feature | Description |
|---------|-------------|
| **Theme Editor** | Visual editor with color pickers (primary, secondary, accent, background, text) and font selectors |
| **Live Preview** | Real-time preview panel showing how theme changes look before saving |
| **Theme Templates** | Save themes as reusable templates; built-in presets in `src/lib/theme.ts` (Launchpad, Dark Conference, Clean & Minimal, Corporate) |
| **Year-to-Year Porting** | Clone themes between events for consistent branding across years |
| **CSS Variable Injection** | Themes applied via CSS custom properties for full layout control |
| **20+ Font Options** | Web-safe and Google Fonts including Inter, Verdana, Georgia, Fira Code, and more |

---

## Ticketing & Registration

| Feature | Description |
|---------|-------------|
| **Multiple Ticket Types** | Create unlimited ticket tiers with custom pricing, quantities, and sale windows |
| **Shopping Cart** | Multi-ticket selection with quantity controls and running total |
| **Stripe Checkout** | Secure payment processing via Stripe Checkout Sessions |
| **Duplicate Prevention** | Blocks duplicate registrations by Clerk user ID and email per event |
| **Discount Codes** | Percentage or flat-amount discounts with usage limits and expiration dates |
| **Scholarship Tickets** | Dedicated scholarship ticket types with auto-generated discount codes |
| **Virtual Tickets** | Separate virtual attendance tickets for hybrid events |
| **QR Code Check-In** | Unique QR codes per registration for on-site check-in |
| **Registration Management** | Admin view with search, filter, export, and status management |

---

## Stripe Refund Interface

| Feature | Description |
|---------|-------------|
| **Full & Partial Refunds** | Process full or custom-amount refunds directly from the admin panel |
| **Reason Tracking** | Record refund reasons (customer request, duplicate, event cancelled, other) |
| **Refund History** | Complete audit trail of all processed refunds with Stripe refund IDs |
| **No Stored Cards** | Zero credit card storage — all payments handled securely through Stripe |
| **Automatic Status Update** | Registration status automatically set to Cancelled after refund |
| **Email Confirmation** | Automatic refund confirmation email sent to the attendee |

---

## Call for Proposals (CFP)

| Feature | Description |
|---------|-------------|
| **Multi-Step Wizard** | Guided submission form: Profile → Talk Details → Requirements → Review |
| **Talk Formats** | Keynote, Session, Lightning Talk, Workshop, Panel |
| **Difficulty Levels** | Beginner, Intermediate, Advanced, All Levels |
| **Track Preferences** | Speakers can indicate preferred tracks |
| **File Uploads** | Slides URL and video URL fields for supporting materials |
| **Travel & AV Needs** | Capture travel requirements and AV equipment needs |
| **CFP Review System** | Multi-reviewer scoring on relevance, clarity, speaker credibility, and overall quality |
| **Status Workflow** | Submitted → Under Review → Accepted/Declined/Waitlisted → Confirmed |

---

## Speaker Management

| Feature | Description |
|---------|-------------|
| **3D Speaker Cards** | Flip-animation cards showing photo/title on front, talk details on back |
| **Speaker Directory** | Cross-event searchable directory with past talks and years participated |
| **Speaker Portal** | Dedicated portal for speakers to manage their submissions and session details |
| **Deadline Tickler System** | Automated reminders at 7, 3, and 1 day before deadlines (slides, bio, travel, AV, confirmation) |
| **Speaker Communications** | Full comms log with templates for every stage (CFP received → post-event thank you) |
| **Returning Speaker Badges** | Visual indicator for speakers who have presented in previous years |

---

## Schedule & Sessions

| Feature | Description |
|---------|-------------|
| **Multi-Track Schedule** | Organize sessions across multiple tracks with color coding |
| **Room Assignment** | Assign sessions to specific rooms with capacity tracking |
| **Session Types** | Talk, Keynote, Workshop, Panel, Break, Lunch, Networking, Lightning |
| **Drag & Drop** | Visual schedule builder in the admin panel |
| **Session Reviews** | Post-event attendee reviews with 1–5 star ratings and comments |
| **Review Moderation** | Admin approval workflow for public reviews with highlight marking |
| **Video Links** | Attach YouTube or Vimeo recordings to sessions post-event |
| **Slides Links** | Link to presentation slides for each session |

---

## Event Recap

| Feature | Description |
|---------|-------------|
| **Full Recap Mode** | Complete post-event page with all sessions, reviews, and videos |
| **Highlights Only** | Filter to show only highlighted sessions with videos and top reviews |
| **Video Embeds** | Native YouTube and Vimeo embeds with privacy-respecting URLs |
| **Star Ratings** | Average ratings displayed per session with individual review details |
| **Date Grouping** | Sessions organized by day with expandable cards |
| **Review Highlights** | Amber-highlighted cards for admin-selected standout reviews |

---

## Coming Soon Mode

| Feature | Description |
|---------|-------------|
| **Staging Page** | Pre-launch landing page with event name, dates, and teaser message |
| **Countdown Timer** | Live countdown to launch date or event start date |
| **Email Capture** | "Get Notified" form collecting early-access emails |
| **Custom CTA** | Configurable call-to-action button text |
| **Email Export** | CSV export of collected emails from admin panel |
| **Auto-Publish** | Optional launch date for automatic transition to Published status |
| **Hidden Navigation** | Schedule, Speakers, Tickets links hidden until event is published |

---

## Sponsor Management

| Feature | Description |
|---------|-------------|
| **Tiered Sponsorship** | Configurable sponsor tiers with pricing, benefits, and logo sizes |
| **Sponsor Portal** | Dedicated portal for sponsors to upload assets and track deliverables |
| **Asset Management** | Logo, email ad, banner, booth graphic, video, and document uploads with approval workflow |
| **Booth Assignment** | Assign booth numbers and locations to sponsors |
| **Contract Tracking** | Upload and track sponsor contracts with payment status |

---

## Scholarship Program

| Feature | Description |
|---------|-------------|
| **Application Form** | Multi-category applications (Underrepresented in Tech, Veteran, Student, Career Transition, etc.) |
| **Review Workflow** | Admin review with approve/deny and reviewer notes |
| **Auto-Generated Codes** | Discount codes automatically created for approved applicants |
| **Status Tracking** | Full lifecycle: Pending → Approved/Denied → Code Sent → Registered |

---

## Volunteer Management

| Feature | Description |
|---------|-------------|
| **Volunteer Applications** | Online form with availability, skills, and role preferences |
| **Shift Assignment** | Assign roles and shifts to approved volunteers |
| **Skill Matching** | Tag volunteers with skills (registration, AV support, social media, etc.) |
| **Check-In Tracking** | Track volunteer check-ins on event day |
| **Monday.com Sync** | Optional bidirectional sync with Monday.com boards |

---

## Networking Directory

| Feature | Description |
|---------|-------------|
| **Attendee Profiles** | Opt-in networking profiles with bio, photo, and social links |
| **Search & Filter** | Search attendees by name, organization, or interests |
| **Looking For / Offering** | Match attendees by what they're seeking and what they can offer |
| **Privacy Controls** | Per-attendee visibility toggle and opt-in/opt-out |

---

## Virtual Events

| Feature | Description |
|---------|-------------|
| **Webinar Providers** | Integration with Livestorm, Zoom, YouTube Live, StreamYard, Custom RTMP |
| **Virtual Sessions** | Dedicated virtual session management with join/host URLs |
| **Attendance Tracking** | Track join times, leave times, watch duration, and peak concurrent viewers |
| **Virtual Registration** | Separate registration flow for virtual attendees |
| **Recording Management** | Capture and link session recordings |

---

## Communications

| Feature | Description |
|---------|-------------|
| **Speaker Comms** | 16 pre-built email templates covering the full speaker journey |
| **Scheduling** | Schedule emails for future delivery |
| **Status Tracking** | Track email status: Pending → Sent → Delivered → Opened → Clicked |
| **ESP Integration** | Sync with Beehiiv, Kit, Mailchimp, ActiveCampaign, HubSpot, SendGrid |
| **Daily Reports** | Automated daily event summary reports via cron |

---

## AI Support Agent

| Feature | Description |
|---------|-------------|
| **Chat Widget** | Embeddable chat widget for attendee support |
| **Context-Aware** | Agent knows event details, schedule, venue, FAQ, and policies |
| **Configurable** | Custom agent name and additional context per event |
| **Chat History** | Full conversation logging with escalation support |
| **Input Limits** | 2000-char input cap, 20-message history limit for safety |

---

## MCP Server (AI Agent Connectivity)

| Feature | Description |
|---------|-------------|
| **JSON-RPC Protocol** | Standards-compliant Model Context Protocol server |
| **7 Read-Only Tools** | `get_event_info`, `list_sessions`, `list_speakers`, `get_registration_status`, `search_faq`, `get_venue_info`, `list_sponsors` |
| **Bearer Token Auth** | API key authentication with MCP-scoped keys |
| **Rate Limiting** | 60 requests/minute per API key |
| **Audit Logging** | Every MCP tool call logged for security |
| **Agent Compatibility** | Works with Claude, ChatGPT, Manus, and any MCP-compatible agent |
| **Discovery Manifest** | `.well-known/mcp.json` for automatic tool discovery |

---

## Authentication & SSO

| Feature | Description |
|---------|-------------|
| **Clerk Authentication** | Full auth flow with sign-up, sign-in, and profile management |
| **OAuth Providers** | Google, Microsoft, GitHub, LinkedIn sign-in |
| **SAML SSO** | Enterprise SAML single sign-on support via Clerk |
| **Domain Restriction** | Restrict event access to specific email domains |
| **Per-Event SSO** | Configure SSO settings independently per event |

---

## GitHub Backup

| Feature | Description |
|---------|-------------|
| **Configuration Export** | Export event config (events, themes, tickets, tracks, rooms, FAQ, sponsors, policies) as JSON |
| **GitHub Push** | Push backups directly to a GitHub repository from the admin panel |
| **Backup History** | Audit log of all backups with timestamps |
| **Privacy-Safe** | Excludes personal data and secrets from exports |

---

## Promoter Reporting

| Feature | Description |
|---------|-------------|
| **Report Types** | Registration summary, ticket sales, scholarship summary, sponsor summary, full event report, daily updates |
| **Token-Based Access** | Shareable report links with unique tokens (no login required) |
| **Charts & Visualizations** | Interactive charts via Recharts (pie, bar, line) |
| **Data Tables** | Detailed breakdowns with sortable columns |
| **Print-Friendly** | Optimized for printing with Tailwind print variants |

---

## REST API

| Feature | Description |
|---------|-------------|
| **Full CRUD** | Complete REST API for events, sessions, registrations, CFP, sponsors, rooms, FAQ, scholarships, reports |
| **API Key Auth** | Scoped API keys (read, write, admin, mcp) with SHA-256 hashing |
| **Field Allowlists** | Strict input validation — no mass-assignment vulnerabilities |
| **Pagination** | Cursor-based pagination on list endpoints |
| **Webhook Support** | Stripe webhook with signature verification and idempotent processing |

---

## Admin Panel

| Feature | Description |
|---------|-------------|
| **Dashboard Sidebar** | Collapsible navigation with all management sections |
| **Event Sub-Navigation** | Per-event tabs: Settings, Schedule, Registrations, CFP, Review, Sponsors, Scholarships, Volunteers, Theme, Virtual, Reviews |
| **Audit Trail** | Comprehensive logging of all admin actions with IP address tracking |
| **Multi-Event Switching** | Quick switch between events from the sidebar |

---

## Security

| Feature | Description |
|---------|-------------|
| **SHA-256 API Keys** | Keys hashed before storage — plaintext never persisted |
| **Timing-Safe Comparison** | CRON secrets validated with `crypto.timingSafeEqual` |
| **Stripe Signature Verification** | Webhook payloads verified against Stripe signing secret |
| **Idempotent Webhooks** | Duplicate payment processing prevented |
| **Input Sanitization** | All user inputs validated and length-limited |
| **Field Allowlists** | Every API endpoint restricts updatable fields |
| **Rate Limiting** | MCP server rate-limited at 60 req/min per key |

---

## Deployment & Infrastructure

| Feature | Description |
|---------|-------------|
| **Next.js 14** | App Router with server components, server actions, and streaming |
| **PostgreSQL** | Production-ready database with Prisma ORM |
| **Vercel Ready** | Optimized for Vercel deployment with cron job support |
| **Environment Config** | All secrets via environment variables — no hardcoded credentials |
| **Prisma Migrations** | Schema versioning and safe database migrations |
| **Seed Data** | Database seeding for default themes and initial configuration |

---

*Built with Next.js, Prisma, Clerk, Stripe, Tailwind CSS, and shadcn/ui*
