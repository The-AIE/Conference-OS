# Feature walkthrough scripts (B35 / issue #76)

**Status:** scripts and production plan only — **no rendered MP4s in this PR.**

GitHub issue [#76](https://github.com/mrhinkle/conference-os/issues/76) (backlog **B35**) asks for auto-generated narrated feature walkthrough videos: Playwright capture of the **real** product, TTS narration, ffmpeg assembly, regenerable when the UI changes.

A headless coding agent session **cannot** honestly ship those videos without:

1. A running, seeded ConferenceOS demo instance (Clerk-auth admin + public demo event).
2. Browser automation that records video (`recordVideo` or equivalent).
3. A TTS provider (ElevenLabs / macOS `say` / OpenAI) wired for batch jobs.
4. ffmpeg mux + captions + branded bumper.

This directory ships what **is** buildable today: **human- and agent-ready narration scripts** for each major feature, plus a concrete pipeline spec for the first implementation that *does* have capture + TTS.

Do **not** check in placeholder `.mp4` files or fabricated screenshots labeled as walkthroughs. Generative video (Veo/Sora/Kling) is the wrong tool for product walkthroughs — it invents fake UI. Capture must show the live app.

## Audience of the finished videos

| Surface | Use |
|---|---|
| Internal docs | Embed under `docs/user/*` and `/help` (B2/B3) once rendered |
| Help agent | Link the exact clip for “how do I…” answers (B4b) |
| Organizer product (later) | Same engine for event-specific “how to register” / booth explainers |

## Catalog

| ID | Feature | Audience | Target length | Script |
|---|---|---|---|---|
| FW-01 | Create event & settings | Organizer | ~60–90s | [01-create-event.md](./01-create-event.md) |
| FW-02 | Tickets | Organizer | ~60–75s | [02-tickets.md](./02-tickets.md) |
| FW-03 | Public registration | Attendee | ~45–60s | [03-public-register.md](./03-public-register.md) |
| FW-04 | CFP submit + organizer review | Speaker + organizer | ~75–90s | [04-cfp-and-review.md](./04-cfp-and-review.md) |
| FW-05 | Schedule builder & publish | Organizer | ~75–90s | [05-schedule-builder.md](./05-schedule-builder.md) |
| FW-06 | Event-day check-in | Staff / organizer | ~45–60s | [06-check-in.md](./06-check-in.md) |
| FW-07 | Messaging / broadcasts | Organizer | ~60–75s | [07-messaging.md](./07-messaging.md) |
| FW-08 | Sponsorship workspace | Organizer | ~60–75s | [08-sponsorship.md](./08-sponsorship.md) |
| FW-09 | Reports & exports | Organizer | ~45–60s | [09-reports.md](./09-reports.md) |
| FW-10 | Attendee home / onboarding | Attendee | ~45–60s | [10-attendee-home.md](./10-attendee-home.md) |
| FW-11 | Sponsor portal | Sponsor | ~45–60s | [11-sponsor-portal.md](./11-sponsor-portal.md) |
| FW-12 | Speaker proposal path | Speaker | ~45–60s | [12-speaker-cfp.md](./12-speaker-cfp.md) |

## Script format (every file)

Each walkthrough file uses the same shape so a future runner can parse it:

```markdown
## Meta
- id, audience, routes, seed prerequisites, estimated seconds

## Success proof
- The on-screen state that must appear in the last 2–3 seconds

## Storyboard
| # | On screen (action) | Narration (spoken) | ~sec |

## Notes for capture
- Auth role, demo data, elements to mask, zoom targets
```

Narration is written for spoken English (short sentences, no markdown, no “click the hamburger” jargon unless the control is literally labeled that way). Prefer **role / accessible name** targets over brittle CSS.

## Seed and environment for any future capture

Recommended local / CI demo:

```bash
# From a dedicated worktree or CI job — never against production
npm run seed:demo   # scripts/seed-demo.ts — all roles + tiers, prod-guarded
npm run dev         # or preview URL of a nonprod deploy
```

- **Demo event slug:** use the seeded slug (verify after `seed:demo`; do not hard-code a production event).
- **Organizer auth:** Clerk test user with `admin` role; never record live credentials.
- **Payments:** Stripe test/placeholder only; skip live card entry or use test cards with mask.
- **PII:** mask emails, phones, and real names in `privacy.mask` when using Demo Forge or Playwright.

## Related docs

- Backlog item: [`docs/FEATURE-BACKLOG.md`](../FEATURE-BACKLOG.md) § B35
- Organizer / attendee / speaker / sponsor guides: [`docs/user/`](../user/)
- Pipeline implementation plan: [`pipeline-spec.md`](./pipeline-spec.md)
- Concurrent agent rules: [`docs/concurrent-agents.md`](../concurrent-agents.md)

## What this PR deliberately does **not** do

- No Playwright capture package under `tests/` or `scripts/` yet (would need a green demo env + CI secrets design).
- No TTS API keys, no ffmpeg wrapper, no MP4 assets in git.
- No organizer-facing “generate walkthrough” UI (product half of B35 — depends on the internal pipeline first).
- No merge of this branch by the authoring agent — open PR only.

When a session has real browser recording + TTS (e.g. Demo Forge + `voice: system`/`openai`, or in-repo Playwright `recordVideo` + ElevenLabs + ffmpeg), start with **FW-03 Public registration** or **FW-06 Check-in** as a ~45–60s pilot: short path, clear success proof, low auth friction for public register / kiosk-style check-in.
