# DONE-REPORT — Issue #322 (event hero redesign + site-wide footer)

**Branch (original lane, historical):** `fleet/322-event-hero`
**Worktree:** `~/workspace/cos-lanes/lane-322`
**Date:** 2026-08-02
**Commits:**

- `d275a93` feat(#322): add EventAttendeeOrganization for hero marquee
- `c6683c5` feat(#322): redesign event hero, marquee, and event-wide footer

No GitHub PR/push (coordinator owns claims/PRs).

**Update (2026-08-03):** shipped as PR #1027 on branch
`feat/322-event-hero-footer` (renamed from the lane branch above), through
three cross-vendor review rounds. Round 3 caught the custom-hero-CTA
availability bypass (fixed in `src/lib/event-hero-ctas.ts`), the lower
tickets-band CTA not sharing that same availability gate (fixed in
`page.tsx`), and an unnecessary inventory query for hidden/external events
(also fixed in `page.tsx`). See the PR for the full review history.

---

## What was built

### 1. Hero redesign (allthingsai.org-style default / Orbit template)

- Dominant `h1` from `EventPageConfig.heroHeadline` (falls back to event name).
- Supporting meta row: **conference name · date · format** (`In person` / `Virtual` / `Hybrid`).
- Centered full-bleed Orbit hero with space background; Broadside keeps split typographic layout with the same meta + CTA rules.
- Social links **removed from the hero** (moved to footer).

### 2. Availability-conditional CTAs (no dead buttons)

Pure helpers in `src/lib/event-hero-ctas.ts`:

| CTA | Shown when |
| --- | --- |
| **Get Tickets** | External ticket URL open, **or** native sales open **and** ≥1 purchasable `TicketType`. A custom hero CTA (organizer-configured label/href) only changes *where* the button points — it never bypasses this availability check (round 3 fix: an earlier version of this table, and the code, both let a custom CTA show with zero purchasable inventory). |
| **Submit a Talk** | `cfpOpen` (and type allows CFP) |
| Subscribe | Always (Beehiiv form) |

### 3. Attendee-organizations marquee

- New additive model `EventAttendeeOrganization` (see `SCHEMA-NOTES.md`).
- Public page loads ordered orgs → `CompanyMarquee` under the hero.
- **Section omitted entirely** when the list is empty (no placeholders).
- Marquee CSS already respects `prefers-reduced-motion` (`.ata-ticker-track` in `globals.css`).

### 4. Site-wide event footer

- New `src/components/event-public-footer.tsx`: branding, socials, standard links (Overview / Schedule / Speakers / Sponsors / Policies), Powered-by line.
- Rendered from `events/[eventSlug]/layout.tsx` on **every** public event page.
- `(public)/layout.tsx` suppresses its minimal footer when `eventSlug` is present (no double footer).

### 5. Organizer control panel

- **Public page** settings tab: existing headline override + new **Attendee organizations** CRUD (add / edit / remove / reorder).
- Logo is a validated HTTPS image URL (same pattern as branding logo fields).

### 6. Tests

- `tests/unit/event-hero-ctas.test.ts` — CTA visibility, marquee empty omission, headline override fallback, format labels.
- `tests/unit/public-link-names.test.ts` — updated for #322 (gated Submit a Talk; socials not in hero). Existing test name retained.

---

## Judgment calls

1. **External tickets without local `TicketType` rows still show Get Tickets** — AC text says “when ticket types exist,” but `#784` external-ticket flow often has no ConferenceOS types; hiding would regress third-party sales. Native path still requires types.
2. **Logo “upload” = URL field** — matches existing branding/public-page controls; no new UploadThing surface in this lane.
3. **Headline default remains event name** (existing `resolveEventPageConfig`); override is organizer-editable. Supporting meta always includes name so an evocative override still shows the conference identity.
4. **Subscribe retained** on the hero alongside gated CTAs (#720 / existing tests).
5. **Schema:** new model preferred over sponsor/homepage reuse — documented in `SCHEMA-NOTES.md`.

---

## Gate output (real)

### `npx prisma generate`

```
Loaded Prisma config from prisma.config.ts.

Prisma schema loaded from prisma/schema.prisma.

✔ Generated Prisma Client (v7.9.1) to ./node_modules/@prisma/client in 539ms
```

### `npx tsc --noEmit`

```
tsc exit: 0
```

(Zero errors. No baseline comparison needed — clean tree.)

### `npm test -- tests/unit/event-hero-ctas.test.ts tests/unit/event-page-config.test.ts tests/unit/public-link-names.test.ts`

```
 RUN  v4.1.10 /Users/markhinkle/workspace/cos-lanes/lane-322

 ✓ tests/unit/public-link-names.test.ts (11 tests) 4ms
 ✓ tests/unit/event-page-config.test.ts (13 tests) 3ms
 ✓ tests/unit/event-hero-ctas.test.ts (14 tests) 5ms

 Test Files  3 passed (3)
      Tests  38 passed (38)
```

(Also verified `external-ticket.test.ts` 14/14 earlier in the session.)

### `npm run build`

Exit code **0**. Excerpt:

```
> conference-os@0.1.19 build
> next build

▲ Next.js 16.2.12 (Turbopack)

✓ Compiled successfully in 11.7s
  Running TypeScript ...
  Finished TypeScript in 15.1s ...
✓ Generating static pages using 9 workers (51/51) in 295ms
  Finalizing page optimization ...
```

Notes during SSG: `prisma:error` / `ECONNREFUSED` and `[homepage] Database query failed … rendering static fallback` — expected with no local `DATABASE_URL`; build still completed successfully. Local `npm run build` does not apply migrations (per AGENTS.md).

---

## Files touched (product)

| Area | Paths |
| --- | --- |
| Schema | `prisma/schema.prisma`, `prisma/migrations/20260802180000_event_attendee_organization/`, `SCHEMA-NOTES.md` |
| Public UI | `event-landing-sections.tsx`, `page.tsx`, `layout.tsx` (event), `(public)/layout.tsx` |
| Components | `event-public-footer.tsx`, reuses `company-marquee.tsx` |
| Lib | `event-hero-ctas.ts` |
| Organizer | settings `actions.ts`, `page.tsx`, `settings-client.tsx`, `public-page.tsx`, `attendee-organizations.tsx` |
| Tests | `event-hero-ctas.test.ts`, `public-link-names.test.ts` |
