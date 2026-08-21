# Analytics: PostHog (available, not yet integrated)

Moved from `AGENTS.md` in the 2026-08 governance simplification; the facts
are unchanged.

We have a PostHog account; the SDK is **not** wired into this app yet. When a
feature needs product analytics, session replay, feature flags / A-B
experiments, in-app surveys, or error tracking, PostHog is the sanctioned tool
— don't add a competing analytics dependency. Estimated cost at current scale
is $0/mo (free tier: 1M events, 5K replays, 1M flag requests monthly). Two
rules when integrating: ConferenceOS gets its **own PostHog organization**
(don't share Chatterbuilt's — each org gets its own free tier), and sample
session replay (10–20%, or admin/organizer surfaces only) because event-week
attendee traffic would blow past the 5K free recordings.
