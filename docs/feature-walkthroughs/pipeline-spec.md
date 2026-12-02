# B35 pipeline spec — Playwright + TTS + ffmpeg

This is the implementation plan for auto-updating narrated walkthroughs. Scripts in this directory are the **content** layer; this file is the **engine** layer. Nothing here is shipped as running code yet.

## Principles (from FEATURE-BACKLOG B35)

1. **Capture the real app.** Scripted browser automation against a seeded demo instance. Not generative video of a hallucinated UI.
2. **AI owns script, voice, captions.** Humans (or agents) maintain the storyboard markdown; TTS and optional caption generation fill audio.
3. **Regenerate on UI change.** Prefer CI or a nightly job over one-off Loom files that rot.
4. **Env-gated media keys.** Only `DATABASE_URL` is required for the app; TTS/avatar keys optional; degrade to text docs when unset.
5. **Dual use later.** Same engine can power organizer-facing event tutorials (register, booth, schedule) once the internal path is solid.

## Stages

```
storyboard.md  →  capture runner  →  video.webm
       ↓                                  ↓
 narration.txt  →  TTS provider  →  voice.wav  →  ffmpeg mux → walkthrough.mp4
                                                         ↗
                                              captions.vtt + bumper
```

### 1. Storyboard source

- Path: `docs/feature-walkthroughs/FW-*.md` (this PR).
- Machine-readable fields to add when coding the runner (front matter YAML):

```yaml
id: FW-03
route_start: /events/{demoSlug}/register
role: public   # public | organizer | sponsor | staff
seed: demo
duration_target_sec: 55
success_selector: 'text=Confirmation'  # refine against live UI
mask:
  - '[data-testid="email"]'
```

### 2. Capture (Playwright)

Suggested package location (future): `scripts/walkthroughs/` or `tests/walkthroughs/`.

- `playwright.chromium.launch` with `recordVideo: { dir, size: { width: 1440, height: 900 } }` **or** step screenshots + Ken Burns in ffmpeg.
- Drive actions from the storyboard table (click role/name, fill, wait for network idle where needed).
- Prefer `getByRole`, `getByLabel`, `getByTestId` — add `data-testid` in product PRs only when a critical step is otherwise unstable.
- Auth: storageState for organizer/sponsor; public flows need no login.
- Base URL: `PLAYWRIGHT_BASE_URL` → local `http://127.0.0.1:3000` or nonprod preview. Never production with real attendee data.

### 3. Narration audio (TTS)

Order of preference for the first internal pipeline:

| Provider | When | Notes |
|---|---|---|
| macOS `say` → AIFF/WAV | Local human/agent pilot | Free, offline; quality OK for draft |
| OpenAI TTS | CI with `OPENAI_API_KEY` | Good quality, simple API |
| ElevenLabs | Production polish | Best voice; env-gate `ELEVENLABS_API_KEY` |
| HeyGen / avatar | Optional presenter | Expensive; only after human review of script |

Generate one audio file per walkthrough from the concatenated narration column (or per-step segments with silence padding matched to step timestamps).

### 4. Assembly (ffmpeg)

Minimum viable mux:

```bash
# Pseudo — exact flags belong in a real script when implemented
ffmpeg -y \
  -i capture.webm \
  -i narration.wav \
  -filter_complex "[0:v]scale=1440:900,fps=30[v]" \
  -map "[v]" -map 1:a \
  -c:v libx264 -c:a aac -shortest \
  public/help/walkthroughs/FW-03.mp4
```

Nice-to-haves (phase 2):

- Soft zoom on active control (cursor coordinates from Playwright).
- Auto-captions (Whisper or provider captions → WebVTT).
- 3-second branded intro/outro bumper (static PNG + fade).
- Vertical crop export for Shorts later (not required for docs).

### 5. Surfacing

| Phase | Where |
|---|---|
| 1 | Links from `docs/user/*.md` and `/help/[guide]` |
| 2 | B3 contextual help panel (`?` per page) embeds matching FW-id |
| 3 | Help agent retrieval returns video URL for matching intent |
| 4 | Organizer product: pick flow + voice → job queue → embed on event pages |

Artifacts: commit small WebVTT + markdown; store MP4s in object storage or `public/help/walkthroughs/` only if size policy allows (prefer CDN / R2 / S3 with hashed filenames).

## CI sketch (not implemented)

```yaml
# conceptual — do not paste as-is without secrets review
on:
  workflow_dispatch:
  schedule:
    - cron: '0 6 * * 1'   # weekly refresh
jobs:
  walkthroughs:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npx prisma generate && npm run seed:demo
      - run: npm run build && npm run start &
      - run: npx playwright install chromium
      - run: node scripts/walkthroughs/run-all.mjs
        env:
          PLAYWRIGHT_BASE_URL: http://127.0.0.1:3000
          TTS_PROVIDER: openai   # or none for video-only
      - uses: actions/upload-artifact@v4
        with:
          name: walkthrough-mp4s
          path: artifacts/walkthroughs/
```

Hard rules for CI:

- Use nonprod database only.
- No production Clerk live keys.
- Fail the job if any storyboard step times out — do not publish a half video as “done.”
- Treat TTS spend as metered; default weekly, not on every PR.

## Pilot recommendation

**First POC (single feature):** FW-03 Public registration or FW-06 Check-in.

Why:

- Short happy path.
- Clear success frame (confirmation / checked-in state).
- Public register needs no organizer auth; check-in needs staff but is visually simple.
- Proves capture + TTS + mux without multi-page admin navigation.

Acceptance for the pilot:

1. MP4 plays 45–90 seconds.
2. Narration matches on-screen actions within ~0.5s.
3. No real PII or live secrets visible.
4. Re-run produces a new file without hand-editing video.

## Mapping to external Demo Forge skill

Mark’s workspace may also have the **create-product-demos** skill (Demo Forge YAML + optional `voice: system` / HeyGen). That path is valid for one-off marketing clips. For ConferenceOS **in-repo** regenerable docs, prefer the Playwright runner under this repo so CI owns the truth. Converting a storyboard here into Demo Forge YAML is fine for a manual pilot; keep the markdown as the source of truth.

## Out of scope for the first engine PR

- Organizer self-serve generation UI and usage metering.
- Avatar presenters.
- Generative b-roll intros (allowed later as marketing polish, not walkthrough substance).
- Replacing written `docs/user/*` guides — videos **supplement** docs, never replace them.

Before local production build/start commands, configure the [required server keys](../testing-strategy.md#local-production-servers-534).
