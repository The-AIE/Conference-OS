# Project planning

ConferenceOS tracks proposed work, bugs, and release scope in the repository's
GitHub issues and milestones. This file intentionally contains no separate
backlog: duplicating the tracker made completed work look current and exposed
operator notes that were not useful to self-hosters.

Contributors should:

1. Search open issues before starting work.
2. Use the issue's acceptance criteria and the repository rules in
   [`AGENTS.md`](../AGENTS.md).
3. Open a focused pull request that links the issue and reports the checks run.

The code and tests remain authoritative for shipped behavior. The current
documentation precedence rules are in [`docs/README.md`](./README.md).

## Stable historical identifiers

These definitions remain because surviving design and research documents cite
them. They are documentation identifiers, not live status rows or public issue
numbers; GitHub issues and milestones hold current priority and state.

| ID | Stable definition |
|---|---|
| S-5 | Adopt Inngest as the background job and event bus; the initial client, route, and heartbeat established that direction. |
| F-4 | Agent-native service layer: shared mutation services, Zod boundaries, optimistic concurrency, idempotency, audit logging, and domain-event outbox integration. |
| F-6 | Speaker asset deadlines were absorbed into CRM deliverables and the speaker pack. |
| F-8 | Clerk authentication for members, role permissions, and enforced MFA for administrator and owner roles. |
| F-10 | Site-wide SEO/AEO, structured data, sitemaps, and `llms.txt`. |
| F-11 | Page-load optimization through rendering, image/font, and Lighthouse budget work. |
| F-13 | Configurable campaign landing pages under `/go/[slug]`. |
| F-23 | Sponsor booth selection on an expo map with tier filters and transactional holds. |
| F-24 | Docs-as-data help for settings and fields across UI, documentation, and agent context. |
| F-25 | Agent-operable documentation, organizer skills, and guarded MCP write tooling. |
| F-29 | Booth-traffic toolkit: expo passports, demo drops, session funnels, concierge routing, raffles, and analytics. |
| F-31 | Group registration: buy multiple seats, assign them later through claim links, and support transfers. |
| F-33 | Code-of-conduct incident reporting with staff alerts, assignment, and escalation. |
| F-38 | Human-approved AI triage and reply drafting for the organizer inquiry inbox. |
| F-39 | Revocable, sponsor-bound booth-staff credentials with replay and abuse protections. |
| F-42 | Deep service health checks, an organizer health dashboard, and operational alerting. |
| F-44 | Isolated staging behavior and data, test integrations, and controlled production promotion. |
| F-46 | Own-your-data file storage: replace UploadThing with Cloudflare R2, including browser/server upload paths, SSRF-safe host validation, and existing-file backfill. |
| R-1 | Sponsor lead capture; later folded into the lead-sync work. |
| R-2 | Session capacity, RSVP, waitlists, and door attendance scans. |
| R-3 | Live in-session Q&A and polling. |
| R-4 | AI matchmaking and bookable one-to-one meetings. |
| R-5 | AI session summaries, transcripts, and highlight clips. |
| R-6 | Check-in kiosk and on-demand badge printing; later promoted to feature planning. |
| R-7 | Group and corporate registration; later promoted to feature planning. |
| R-8 | Gamification passport and leaderboard. |
| R-9 | Run-of-show and volunteer/staff shift management. |
| R-10 | Referral and ambassador tracked links. |
| R-11 | Code-of-conduct incident reporting; later promoted to feature planning. |
| R-12 | Organizer-side schedule conflict detection. |
| R-13 | Live captioning integration. |
| R-14 | Certificates of attendance/completion; later expanded into continuing-education operations. |
