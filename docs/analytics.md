# Analytics: PostHog (available, not yet integrated)

Moved from `AGENTS.md` in the 2026-08 governance simplification; the facts
are unchanged.

We have a PostHog account; the SDK is **not** wired into this app yet. When a
feature needs product analytics, session replay, feature flags / A-B
experiments, in-app surveys, or error tracking, PostHog is the sanctioned tool
— don't add a competing analytics dependency. Estimated cost at current scale
was $0/mo as of 2026-08 (free tier then: 1M events, 5K replays, 1M flag
requests monthly) — re-check the current tier limits before integrating; the
estimate is conditional, not guaranteed.

Rules when integrating:

- ConferenceOS gets its **own PostHog organization** (don't share
  Chatterbuilt's — each org gets its own free tier).
- Sample session replay (10–20%, or admin/organizer surfaces only) because
  event-week attendee traffic would blow past the 5K free recordings.
  Sampling is a traffic control, **not** the billing safeguard: before
  production capture, set a billing limit or spend cap on each enabled
  PostHog product and enable usage alerts to the organization owner at 80%
  and 100%.
- **Session replay in production is Owner-gated** (it records attendee
  behavior — the AGENTS.md auth/consent boundary applies): integration
  needs owner approval plus configured privacy controls — consent
  handling, PII masking/redaction of inputs, and agreed retention/deletion
  settings — before any production recording is turned on.
