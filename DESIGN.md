---
version: alpha
name: ConferenceOS
description: >-
  Agent-readable design tokens for the ConferenceOS console and public event
  pages (Google DESIGN.md format, mirroring the chatterbuilt DESIGN.md
  contract pattern). Normative source: src/app/globals.css — the contract test
  tests/unit/design-md-contract.test.ts keeps every token below in sync with
  the live stylesheet. Update BOTH files in the same commit.
colors:
  brand: "{colors.nebula-500}"
  nebula-50: "#eef5fe"
  nebula-100: "#d9e8fc"
  nebula-200: "#bcd7fa"
  nebula-300: "#8ebdf6"
  nebula-400: "#5a9cef"
  nebula-500: "#307fe2"
  nebula-600: "#2264c4"
  nebula-700: "#1d4f9e"
  nebula-800: "#1d4382"
  nebula-900: "#1d3a6b"
  rocket-50: "#fef6ee"
  rocket-100: "#fdead7"
  rocket-200: "#fad1ae"
  rocket-300: "#f6b17b"
  rocket-400: "#ef8b39"
  rocket-500: "#ec7723"
  rocket-600: "#dd5f19"
  rocket-700: "#b74917"
  rocket-800: "#923a1a"
  rocket-900: "#763218"
  space-700: "#1c2a47"
  space-800: "#122036"
  space-900: "#0b1426"
  background: "oklch(1 0 0)"
  foreground: "oklch(0.145 0 0)"
  primary: "oklch(0.205 0 0)"
  primary-foreground: "oklch(0.985 0 0)"
  muted-foreground: "oklch(0.556 0 0)"
  border: "oklch(0.922 0 0)"
  destructive: "oklch(0.577 0.245 27.325)"
  ring: "oklch(0.708 0 0)"
typography:
  console-body:
    fontFamily: Geist
    role: Admin console and organizer workspace body copy
  console-mono:
    fontFamily: Geist Mono
    role: Code, IDs, tokens, technical values
  public-body:
    fontFamily: Montserrat
    role: Public event pages, body copy (scoped .public-theme) — the type ramp for every tenant
  public-heading:
    fontFamily: Verdana
    role: Public .public-theme headings — deliberate system stack, not a fallback failure
  public-stat:
    fontFamily: JetBrains Mono
    role: Stat numbers on public .public-theme pages
rounded:
  base: 0.625rem
  scale: sm 0.6x / md 0.8x / lg 1x / xl 1.4x / 2xl 1.8x / 3xl 2.2x / 4xl 2.6x
---

# ConferenceOS design

## Overview

ConferenceOS has **two visual layers on one token system**:

1. **The console** (organizer workspace, admin surfaces): neutral shadcn/ui
   semantics in oklch — near-black primary on white, quiet borders, full
   light/dark support via the `.dark` class. The console is a professional
   tool; it stays neutral so event branding never fights the chrome.
2. **The Launchpad brand** (marketing surfaces, accents, empty states,
   onboarding): the Nebula Blue and Rocket Orange ramps over Space dark
   backgrounds. Blue is the brand's voice; orange is its energy — used
   sparingly, never as wallpaper.

Public event pages carry a **scoped public type ramp** (`.public-theme`)
which restyles typography inside its scope without touching the console.
The ramp is the same for every tenant.

The normative source for every value on this page is `src/app/globals.css`.
This file is a mirror for agents and designers; if the two disagree, the CSS
is right and this file has a bug.

## Colors

- **Nebula Blue (`nebula-50…900`)** — primary brand hue. `nebula-500`
  (#307fe2) is the brand anchor; 600–700 for hover/active on light, 200–300
  for accents on Space dark.
- **Rocket Orange (`rocket-50…900`)** — energy accent. CTAs and highlights
  only; if orange covers more than ~10% of a view, it's wallpaper — pull back.
- **Space (`space-700/800/900`)** — dark backgrounds for brand/marketing
  panels. Not the console dark mode (that's the semantic `.dark` block).
- **Semantic tokens** (`background`, `foreground`, `primary`, `border`,
  `destructive`, `ring`, …) — shadcn neutrals in oklch, with a parallel
  `.dark` block. Components consume semantics, never raw ramp values, so
  dark mode stays free.
- **Charts** use the `chart-1…5` neutral ramp from the semantic layer.

## Typography

- **Console:** Geist (body) and Geist Mono (code/IDs), loaded via `next/font`
  in `src/app/layout.tsx`.
- **Public `.public-theme` scope:** Montserrat body, Verdana headings (a
  deliberate system stack — do not "fix" it to a webfont), JetBrains Mono
  for stat numbers. `next/font` in `src/app/layout.tsx` loads Montserrat
  and JetBrains Mono onto `--font-public-sans` and `--font-public-mono`.
  Matching `@font-face` rules live in `src/app/public-fonts.css`; that file
  is not imported, so it is not what the browser uses.
- Never introduce a new font family without adding it here and to the
  contract test in the same commit.

## Layout

- Mobile-first, fully responsive 375px–1440px+.
- The organizer workspace is event-scoped: one event's context per view,
  sidebar navigation driven by the sidebar semantic tokens.
- Public pages must work signed-out and require no app download.

## Elevation & Depth

- Depth comes from **borders and background steps** (`card`, `popover`,
  `sidebar` semantics), not heavy drop shadows.
- Dark mode elevations lighten the surface (`oklch(0.205 …)` cards on
  `oklch(0.145 …)` background) rather than adding glow.

## Shapes

- One radius token drives everything: `--radius: 0.625rem`, with the derived
  scale sm 0.6× / md 0.8× / lg 1× / xl 1.4× / 2xl 1.8× / 3xl 2.2× / 4xl 2.6×
  defined in `globals.css`. Never hardcode a `border-radius` — use the scale.

## Components

- Base kit is **shadcn/ui** consuming the semantic tokens; extend by
  composition, not by forking styles.
- Brand ramps (`nebula-*`, `rocket-*`, `space-*`) are available as Tailwind
  color utilities via `@theme` — use them for brand moments, not for
  component internals.

## Do's and Don'ts

- **Do** consume semantic tokens in components; **don't** hardcode hex values
  or raw oklch anywhere outside `globals.css`.
- **Do** keep the console neutral; **don't** leak `.public-theme` (or any tenant
  theme) into organizer/admin surfaces.
- **Do** use Rocket Orange for the one action that matters on a view;
  **don't** use it decoratively.
- **Do** verify both light and dark modes for any console change.
- **Don't** ship the generic startup look — gradient hero, glassmorphism
  cards, purple-on-dark. If a surface could be any SaaS product's, it isn't
  done.
- **Do** update this file and `globals.css` in the same commit — the contract
  test will fail the build if they drift.
