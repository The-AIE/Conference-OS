# Space Jam demo assets — adding cast members and sponsor logos

The AI Space Jam demo event (`/events/ai-space-jam`) is the product's shop
window, so its art is real work product, not filler. This runbook is how you add
to it without the roster drifting off-style.

Three asset families, generated two different ways:

| Asset | Lives in | Made by |
|---|---|---|
| Character portraits | `public/avatars/space-jam/<slug>.webp` | An image model, from a brief in a JSON file |
| Event feature art | `public/events/<eventSlug>/feature.webp` | Same image model + portrait `styleSpec.render`, landscape briefs |
| Sponsor logos | `public/sponsors/space-jam/<slug>.svg` | A deterministic Node generator |

**One hard boundary up front:** `scripts/seed-ai-space-jam.ts` is operator-run.
Agents edit it and must not execute it against a database. Your job ends at a
green build and a PR.

---

## Adding a cast member (attendee, registrant, speaker)

Everything about a portrait is driven from
`scripts/space-jam-portrait-briefs.json`. It has a `styleSpec` (the approved
look, locked) and a `cast` array (one entry per person). You write the brief;
the scripts handle the rest.

### 1. Write the brief

Append an entry to `cast`:

```json
{
  "slug": "nova-castellan",
  "name": "Nova Castellan",
  "role": "registrant",
  "archetype": "alien",
  "subject": "An alien logistics coordinator with burnished copper skin and a ridged brow, two amber eyes set wide, a shaved scalp with a single dark braid, wearing a quilted flight liner with a credential badge."
}
```

- `slug` must be the kebab-case of `name`. This is not cosmetic — `portraitSlug()`
  in `scripts/seed-ai-space-jam.ts` derives the image path from the person's
  name at seed time, so a mismatch silently falls back to a DiceBear robot.
- `role` is one of `speaker`, `attendee`, `scholarship`, `registrant`.
- `archetype` is `human`, `alien`, or `android`. **Keep the mix spread across
  roles.** A roster where every speaker is an alien and every attendee is human
  reads as segregation rather than fun. Current balance is roughly 21 human /
  13 alien / 9 android; check with `--list` before you skew it.
- `subject` is the only creative field. Describe the person, not the picture —
  lighting, framing, and finish all come from `styleSpec` and must not be
  restated here.

### 2. Get the prompt

Never hand-assemble a prompt, and never retype the style spec — that is how a
roster drifts. Print it:

```bash
node scripts/space-jam-portrait-prompt.mjs --missing
```

`--missing` covers every brief with no committed portrait yet. You can also pass
explicit slugs, or `--all` to reprint the whole cast. `--list` shows slugs,
roles, archetypes, and who is missing art.

### 3. Generate

Feed each printed prompt to the image model at the settings the script echoes in
its header — currently `nano-banana-2`, `1:1`, `2K`. Save each result as
`<slug>.png` in a scratch directory outside the repo.

If you are generating through the kie.ai MCP server, note that its **local task
list lags**: `list_tasks` will report `pending` for tasks the API has already
finished. Poll `wait_for_task` per task ID instead — it queries the API directly
and returns immediately for completed work.

### 4. Process into committed assets

```bash
node scripts/process-space-jam-portraits.mjs /path/to/scratch-dir
```

This trims, center-crops, resizes to 512px, and writes
`public/avatars/space-jam/<slug>.webp`. It skips any file whose slug has no
brief entry and tells you which — that message almost always means a typo'd
slug, not a spurious file.

Do not commit the raw renders. They are ~2–3 MB each; the processed webp is
~35 KB, and the whole 43-portrait cast is 1.5 MB.

### 5. Wire the person into the seed

In `scripts/seed-ai-space-jam.ts`:

1. Add the slug to the `PORTRAIT_SLUGS` set, under the comment for its role.
   This set is what makes `speakerPhotoUrl()` return the local file instead of
   the DiceBear fallback.
2. Add the person to the right data array — `REGISTRATIONS` for attendees and
   registrants, `SPEAKERS` for speakers. Registrations pick up `avatarUrl`
   automatically; you do not set it by hand.

**Registration coverage is a property worth preserving.** Every ticket type
should keep at least one registration, every `RegistrationStatus` should stay
represented, and every `TicketRoleKind` should keep a ticket type behind it. If
you are adding several people, spend them on thin spots rather than piling more
onto `General Admission` / `CONFIRMED`. The check in step 6 will tell you where
the gaps are.

### 6. Verify

```bash
# Briefs, committed art, and the seed's slug set all agree
node -e "
const fs=require('fs');
const briefs=require('./scripts/space-jam-portrait-briefs.json').cast.map(c=>c.slug);
const files=fs.readdirSync('public/avatars/space-jam').filter(f=>f.endsWith('.webp')).map(f=>f.replace('.webp',''));
const src=fs.readFileSync('scripts/seed-ai-space-jam.ts','utf8');
const set=src.slice(src.indexOf('const PORTRAIT_SLUGS'), src.indexOf(']);', src.indexOf('const PORTRAIT_SLUGS')));
const inSet=[...set.matchAll(/\"([a-z0-9-]+)\"/g)].map(m=>m[1]);
console.log('briefs', briefs.length, 'files', files.length, 'PORTRAIT_SLUGS', inSet.length);
console.log('brief with no art:', briefs.filter(s=>!files.includes(s)));
console.log('art with no brief:', files.filter(f=>!briefs.includes(f)));
console.log('slug set with no art:', inSet.filter(s=>!files.includes(s)));
console.log('brief not in slug set:', briefs.filter(s=>!inSet.includes(s)));
"
```

All four lists must be empty. Then the standard gate:

```bash
npx prisma generate && npm run typecheck:ci
npm run build
```

Finally, **look at the portraits at the size they actually render** — 160px,
circular-masked, in the speaker grid — not just at full resolution. Detail that
reads beautifully at 2K can turn to mud in a 160px circle, and that is the size
every visitor sees.

---

## Two failure modes that have already bitten this cast

### Real-person likenesses

Two portraits in the first run came back as recognizable likenesses of working
actors. That cannot ship in a product demo asset. Check every new face against
this before committing it.

The no-celebrity line in `styleSpec.render` is necessary but **not sufficient**.
Cmdr. Quasar Lune reproduced the same actor's face twice with that constraint
active, because the brief itself — "weathered Black man in his sixties,
close-cropped silver hair and beard" — was the attractor. The fix was
over-specifying blunt, asymmetric, unglamorous features until the resemblance
broke.

So: if a face comes back looking like someone, do not just re-roll and hope, and
do not lean harder on the negative constraint. Change the description. A brief
built out of a single famous person's signature features will keep landing on
that person. Where a brief is deliberately over-specified for this reason, say
so in a `subjectNote` field so the next person doesn't tidy it away.

### White trading-card borders

The generator intermittently mats the painting inside a white border, because
"Marvel Masterpieces trading card" implies a bordered card. It does this even
with an explicit prohibition in the prompt — five of the first 28 came back
matted, and re-running with a stronger constraint still produced them.

This is already handled: `process-space-jam-portraits.mjs` detects and trims
near-white matting before cropping. You do not need to fight it in the prompt.
If you ever replace that processing step, keep the trim.

---

## Adding a sponsor logo

Logos are deterministic SVG from `scripts/generate-space-jam-sponsor-logos.mjs`
— no image model involved. Add an entry to the `LOGOS` map using the existing
helpers (`wordmark`, `sub`, `sparkle`, `ring`, `rocket`), then:

```bash
node scripts/generate-space-jam-sponsor-logos.mjs
node scripts/check-space-jam-logos.mjs
```

Register the slug in `HAND_DESIGNED_SPONSOR_LOGO_SLUGS` in
`scripts/seed-ai-space-jam.ts`, or `sponsorLogoUrl()` will fall back to a
DiceBear placeholder.

`doc()` applies the shared drop shadow and sizes the canvas to fit the text, so
pass your natural design width and let it widen.

**Always run the checker.** These lockups declare a font *stack* rather than
embedding glyph outlines, so what renders depends on the viewer's machine. A
viewBox sized to just fit in Helvetica clips the last character the moment a
wider fallback is substituted — that is exactly how "PARSEC VENTURES" shipped
missing its final S. The clip is invisible on whichever machine you designed on.
`check-space-jam-logos.mjs` rasterizes each logo and fails on ink at the canvas
edge, which is the only reliable way to catch it. If it reports a clip, raise
`AVG_ADVANCE_EM` or `RIGHT_MARGIN` in the generator and regenerate.

---

## Adding event feature art

Homepage event cards read `Event.bannerUrl`. Space Jam feature paintings are
generated from `scripts/space-jam-feature-briefs.json`, which **reuses** the
locked portrait `styleSpec.render` rather than copying it.

```bash
node scripts/space-jam-feature-prompt.mjs --missing
# generate each printed prompt at 16:9, 2K, then:
node scripts/process-space-jam-feature-images.mjs /path/to/scratch-dir
```

Wire the resulting `/events/<slug>/feature.webp` into `bannerUrl` (and keep
`logoUrl` on `/brand/space-jam-lockup.svg`) in `scripts/seed-ai-space-jam.ts`.
Do not execute the seed.

No text, logos, or recognizable likenesses — same constraints as portraits.

---

## Related

- `scripts/space-jam-portrait-briefs.json` — locked style spec and every brief
- `scripts/space-jam-portrait-prompt.mjs` — prompt assembly
- `scripts/process-space-jam-portraits.mjs` — raw render → committed webp
- `scripts/space-jam-feature-briefs.json` — landscape feature-art briefs (#918)
- `scripts/space-jam-feature-prompt.mjs` — feature prompt assembly (imports portrait render)
- `scripts/process-space-jam-feature-images.mjs` — raw render → committed 16:9 webp
- `scripts/check-space-jam-logos.mjs` — logo edge-clipping check
- `scripts/generate-space-jam-sponsor-logos.mjs` — logo generator
- `scripts/seed-ai-space-jam.ts` — the demo event seed (operator-run only)
