# WCAG 2.1 AA — human screen-reader checklist

**Issue:** [#103](https://github.com/mrhinkle/conference-os/issues/103)  
**Status:** Automated contracts + targeted code fixes landed; **manual AT pass still required**.  
**Last updated:** 2026-07-25

## Honest scope statement

This repository’s automated a11y checks (Lighthouse CI budgets, unit source/DOM contracts, and prior public-surface batch tests) **are not WCAG 2.1 AA certification**.

Automation can catch missing skip links, unlabeled inputs, missing dialog names, and some contrast regressions. It **cannot** certify:

- Real screen-reader announcement quality (verbosity, order, live-region timing)
- Full keyboard focus traps and “return focus” UX under every browser/AT pair
- Cognitive load, reading order of complex organizer tables, or mobile VoiceOver gestures
- That every interactive state is understandable without sight

**Do not close #103 as “done” solely because unit tests and Lighthouse a11y scores are green.** Close (or re-scope) only after a human has executed the checklist below on a recent build and recorded pass/fail notes.

## What prior work already covered

### a11y-batch-403-405 (PR #414 / commit `96f794e`)

Public event chrome and several public forms received skip link, mobile nav, focus, and naming fixes. Those files are intentionally left alone unless a **new** defect is found:

| Area | Files (off-limits unless new defect) |
|---|---|
| Public layout skip/main | `src/app/(public)/layout.tsx` |
| CFP / register / group / review / schedule / scholarships / volunteers / speakers | under `src/app/(public)/events/[eventSlug]/…` as listed in #103 |
| Landing sections, contact verification | event-landing-sections, contact-verification |
| Speaker cards | `src/components/SpeakerCard.tsx` |
| Regression tests | `tests/unit/public-a11y-batch.test.ts` |

### This PR / branch (issue #103 automated pass)

Auto-verifiable fixes (source + DOM unit tests in `tests/unit/wcag-aa-automated-audit.test.ts`):

| Fix | WCAG criteria (primary) | File(s) |
|---|---|---|
| Homepage skip link + `#main-content` target | 2.4.1 Bypass Blocks | `src/app/page.tsx` |
| Newsletter email label + success/error live roles | 3.3.2 Labels, 4.1.2 Name/Role/Value, 4.1.3 Status Messages | `src/components/newsletter-signup-form.tsx` |
| Chat widget dialog naming, polite live region, button types, Escape, focus on open/return | 4.1.2, 2.1.1, 2.4.3 (partial) | `…/chat-widget.tsx` |
| Organizer/admin skip link + main target | 2.4.1 | `src/app/(admin)/admin-layout-client.tsx` |
| Home mobile Menu/X `aria-hidden` | 1.1.1 / 4.1.2 | `src/components/home-nav-mobile.tsx` |
| Demo discovery dialog naming + close icon hidden | 4.1.2 | `src/components/demo-discovery.tsx` |
| Bug reporter Escape + initial focus + return focus | 2.1.1, 2.4.3 (partial) | `src/components/bug-reporter.tsx` |
| Push enable button contrast (rocket-700, ~5.3:1 on white) | 1.4.3 Contrast (Minimum) | `src/components/push-enable-button.tsx` |

**Not claimed by this PR:** full focus trap inside chat/bug/demo dialogs, complete organizer/event journey AT pass, certification language.

## How to run the automated side locally

```bash
# Source + DOM contracts for #103
npx vitest run tests/unit/wcag-aa-automated-audit.test.ts

# Prior public batch (do not “fix” those surfaces unless new defects appear)
npx vitest run tests/unit/public-a11y-batch.test.ts

# Optional: full unit suite / Lighthouse (needs env + server for LHCI)
npm test
# npm run test:lh   # if LHCI + local server are configured
```

If the environment lacks DB/Clerk/env for a full `next dev` + axe crawl, the unit contracts above are the supported automated gate. Be honest in PR notes when a live axe pass was not run.

## Manual checklist (VoiceOver / NVDA / JAWS)

**Environment to record:** browser + AT + OS (e.g. Safari + VoiceOver on macOS; Chrome + NVDA on Windows).  
**Build:** commit SHA / preview URL.  
**Tester:** name + date.

Legend: leave **Pass/Fail** blank until executed. Use **Notes** for unexpected announcement text, focus order issues, or “N/A for this build.”

### Homepage

| Surface | Task | Expected AT behavior | Pass/Fail | Notes |
|---|---|---|---|---|
| Homepage | Load `/`, Tab once | First focus is “Skip to main content”; activating moves focus to main landmark | | |
| Homepage | Skip link activation | `#main-content` / main receives focus; reading starts in main content | | |
| Homepage | Primary / mobile nav | Toggle announces expanded/collapsed; menu items are named links | | |
| Homepage | FAQ `details`/`summary` | Expand/collapse is announced; answer content is readable after open | | |
| Homepage | Newsletter email field | Field announces name (Email address), required; placeholder is not the only name | | |
| Homepage | Newsletter success | After subscribe, status message is announced without focus loss | | |
| Homepage | Newsletter error | Error is announced (alert); field remains usable | | |

### Event public surfaces

| Surface | Task | Expected AT behavior | Pass/Fail | Notes |
|---|---|---|---|---|
| Event landing | Skip link on `/events/{slug}` | Skip present (from public layout); lands in main | | |
| Event landing | Primary event nav | Current page indicated (`aria-current` where applicable) | | |
| Schedule | Browse sessions | Session titles/times readable; filters/toggles named | | |
| Speakers | Speaker cards | Name/title/company announced sensibly; images not double-spoken if decorative | | |
| Registration | Required fields + errors | Errors announced; focus management to first error if implemented | | |
| Registration success | Confirmation | Status/success content is findable and announced | | |

*Note: many of these public forms were improved in a11y-batch-403-405; re-verify, don’t re-edit unless a new defect appears.*

### Organizer console

| Surface | Task | Expected AT behavior | Pass/Fail | Notes |
|---|---|---|---|---|
| Organizer shell | Load `/organizer/…`, Tab | Skip to main content is first focusable; activates into main | | |
| Site nav | Desktop + mobile site admin nav | Expanded/collapsed announced; icons not spoken as unlabeled graphics | | |
| Event workspace | Mobile drawer / sidebar (if present) | Open/close named; focus not lost off-screen | | |
| Check-in | Scan/search attendee | Results and errors announced; offline state understandable if shown | | |
| Reports / tables | Sample data table | Headers associated; empty states announced | | |

### Dialogs & widgets

| Surface | Task | Expected AT behavior | Pass/Fail | Notes |
|---|---|---|---|---|
| Chat widget | Open launcher | Dialog name is agent name; focus moves into dialog | | |
| Chat widget | Send message | Loading/typing status announced politely; assistant reply announced | | |
| Chat widget | Escape | Closes dialog; focus returns to launcher | | |
| Chat widget | Tab cycle | Focus stays usable (full trap **still manual** — may escape to page behind) | | |
| Bug reporter | Open | Dialog named “Report a bug / feedback”; focus to title field | | |
| Bug reporter | Escape / Cancel | Closes; focus returns to launcher | | |
| Bug reporter | Submit error/success | Alert/status announced | | |
| Demo discovery | `?demo` modal | Dialog named “Demo Mode”; close control labeled; Escape if implemented | | |

### Forms (cross-cutting)

| Surface | Task | Expected AT behavior | Pass/Fail | Notes |
|---|---|---|---|---|
| Any form | Required fields | Required state announced | | |
| Any form | Validation errors | Error text associated and announced | | |
| Any form | Success | Status message announced; next action discoverable | | |

## Still needs a human with AT (this PR does **not** claim)

1. **Full focus trap** inside chat, bug reporter, and demo discovery (lightweight Escape + initial focus only).
2. **Live message announcement timing** under VoiceOver/NVDA (polite live region present; quality unverified).
3. **Complete event registration / CFP / scholarship / volunteer** journeys with AT (batch fixed structure; human pass not executed here).
4. **Organizer check-in, messaging, schedule editor, reports** under AT with real data.
5. **Mobile screen-reader gestures** (rotor, swipe order) on homepage and event landing.
6. **Authenticated axe crawl** of organizer routes in CI (optional; not required by unit gate).
7. **Contrast sweep** of every gray-on-dark decorative pair — only verified rocket-500→700 for the push button in this pass.
8. **Certification / third-party audit** language — never claim “WCAG AA certified” from this checklist alone.

## Suggested recording template

```text
Date:
Build / URL / SHA:
Browser + AT + OS:
Tester:

Summary (3–5 bullets):
- …
Blockers for launch:
- …
Non-blocking follow-ups (file issues):
- …
```

## Related automation

| Artifact | Role |
|---|---|
| `tests/unit/wcag-aa-automated-audit.test.ts` | Source/DOM contracts for #103 fixes |
| `tests/unit/public-a11y-batch.test.ts` | Public batch #403–#405 regression |
| `lighthouserc.json` | Perf + a11y score budgets (not full WCAG) |
| `docs/RISKS.md` | Risk row for remaining manual SR pass |
