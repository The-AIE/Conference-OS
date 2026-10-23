# Form & field integrity — Playwright test plan

**Status:** plan, not yet implemented. Written 2026-08-08 after a live walkthrough of
A production install's public origin produced fifteen defects (#1209–#1223), most of them forms and fields that
looked fine and did not work.

## Why this plan exists

The existing e2e suite tests whether a page **loads** and whether a route **guards**. Nothing tests
whether a form **saves**. Every bug below passed CI:

| Defect | What broke | Would existing e2e catch it? |
|---|---|---|
| #1209 | Org settings save silently fails | No — page loads fine |
| #1223 | Event nav editor empty while public header renders links | No — both pages return 200 |
| #1211 | Register CTA shows for a signed-in user | No — no auth-state assertion on the CTA |
| #1217 | Schedule does not follow event date changes | No — no cross-surface propagation test |
| #1163 | Favicon 404 from a valid-looking DB value | No — asset never fetched |
| #1176 | Sponsor logos rendered as blank white blocks | No — `<img>` present, `naturalWidth` 0 |

The common shape: **HTTP 200 is not evidence that a thing works.** Four of the six render markup that
looks correct and produce nothing usable.

## What already exists (build on it, do not rebuild)

- `playwright.config.ts` — `testDir: tests/e2e`, `baseURL` from `BASE_URL`, three projects:
  `desktop-chrome` (1280×800), `tablet` (820×1180, touch), `mobile` (390×844).
- `tests/e2e/helpers/` — including `signInWithClerkUser`.
- `tests/e2e/authz-route-guard-matrix.spec.ts` — the persona/route matrix, and the
  `AUTHZ_REQUIRE_REAL_CLERK=1` lane (#690) that provisions real Clerk users and DB fixtures.
  **Reuse this lane.** Form persistence cannot be asserted against mocked auth.

## Principles

1. **Assert persistence, not submission.** Fill → save → *reload the page* → assert the value came
   back. A save that returns 200 and writes nothing is the exact failure in #1209.
2. **Assert rendered pixels for images, not markup.** `expect(img).toBeVisible()` passes for a
   blank white block. Use `naturalWidth > 0`, and remember `loading="lazy"` means zero until
   scrolled into view.
3. **Every form must fail loudly.** For each form, submit something invalid and assert a *visible,
   specific* error. A silent no-op must fail the test — that is the #1209 defect class.
4. **Round-trip across surfaces.** Change a value in the organizer UI, then assert the public page
   reflects it. #1217 and #1223 are both organizer/public divergence.
5. **No console errors.** Fail on CSP violations and uncaught exceptions. #1161 (blocked clerk-js)
   and #1176 (blanked logos) were both visible in the console and invisible in the DOM.

## Specs to add

### 1. `organizer-form-integrity.spec.ts` — the core of this plan

Data-driven over a registry of every organizer form. For each: load, assert fields are populated
from current state, edit each field, save, reload, assert persistence, then restore.

Registry entries (one row per form, extend as surfaces are added):

| Surface | Route |
|---|---|
| Organization / site settings | `/organizer/organization` |
| Event settings | `/organizer/events/[slug]/settings` |
| Navigation | `/organizer/events/[slug]/navigation` |
| Schedule | `/organizer/events/[slug]/schedule` |
| Speakers | `/organizer/events/[slug]/speakers` |
| Sponsors / partners | `/organizer/events/[slug]/sponsors` |
| Tickets | `/organizer/events/[slug]/tickets` |
| Expenses / budget | `/organizer/events/[slug]/expenses` |
| Promotions | `/organizer/events/[slug]/promotions` |
| Attendance | `/organizer/events/[slug]/attendance` |
| CRM pipeline | `/organizer/events/[slug]/crm/pipeline` |
| Support | `/organizer/events/[slug]/support` |
| MCP access | `/organizer/admin/mcp-access` |
| Demo mode | `/organizer/admin/demo-mode` |

Per form, assert:

- **Populated on load** — no field that has a stored value renders empty (#1223).
- **Round-trips** — every editable field survives save + reload.
- **Rejects invalid input visibly** — a specific message, not a silent no-op (#1209).
- **Large payloads** — a field that accepts a URL must reject a multi-megabyte `data:` URI with a
  clear message rather than failing the whole save (#1209, #1220).
- **No console errors** during load or save.

### 2. `public-render-integrity.spec.ts`

For the public event pages (`/`, `/events/[slug]`, `/register`, `/cfp`, `/speakers`, `/sponsors`):

- Every `<img>` reaches `naturalWidth > 0` after scrolling it into view — catches #1163, #1176 and
  the CloudFront CSP block, none of which are visible in markup.
- Zero console errors, explicitly including CSP violations.
- No `data:` URI images above a size threshold (an inlined megabyte is a defect, not a design).

### 3. `auth-state-ui.spec.ts`

The same public pages under three personas — signed out, signed in unregistered, signed in
registered — asserting the CTA matches state. Directly covers #1211, and the class of bug where UI
ignores auth.

### 4. `organizer-public-propagation.spec.ts`

Cross-surface round-trips. Change in organizer → assert on public:

- Event dates → schedule day boundaries (#1217), including the event timezone, since a naive date
  shift moves sessions across days.
- Navigation items → public header (#1223).
- Section visibility/order → public page (#1213).
- Organization name/logo → public header and page metadata.

### 5. Extend `responsive.spec.ts`

Run the form-integrity registry at the `mobile` and `tablet` projects too. Contrast and control
sizing (#1214) belong here — assert computed contrast ratios against WCAG AA rather than eyeballing
colour.

## Running

This repo's dev server binds port **3111** (not 3000). Replace `PREVIEW_URL` with a real
deployment URL — it is a placeholder, and angle brackets are avoided deliberately since they are
shell operators.

```bash
BASE_URL=http://localhost:3111 npx playwright test
BASE_URL=http://localhost:3111 npx playwright test tests/e2e/organizer-form-integrity.spec.ts
BASE_URL=https://PREVIEW_URL npx playwright test --project=desktop-chrome
```

Form-integrity specs need the `AUTHZ_REQUIRE_REAL_CLERK=1` lane and a `DATABASE_URL`; without them
they should **skip loudly**, never silently pass. Locally that means an unmissable console warning.
In CI, skipping must be **fail-closed**: run these specs inside the protected
`clerk-authz-matrix` lane (#690), where `AUTHZ_REQUIRE_REAL_CLERK=1` makes a missing or broken env
an error — otherwise a misconfigured secret quietly skips the whole suite forever and the checkmark
lies (per CodeRabbit's review of this plan).

## Sequencing

1. `organizer-form-integrity.spec.ts` with two or three forms, including `/organizer/organization`
   — it should fail immediately against #1209 and prove the harness detects the real defect.
2. Extend the registry to every form.
3. `public-render-integrity.spec.ts` — cheap and catches a whole recurring class.
4. `auth-state-ui.spec.ts`, then propagation, then responsive/contrast.

Do not write all five at once. Step 1 failing against a known live bug is the evidence that the
approach works; a suite written all at once and green on the first run is more likely to be asserting
nothing than to be reporting a healthy product.

## Caveat

This plan is written from a read of the repo, not from having run these specs. The route list should
be confirmed against the real organizer navigation before implementation — some paths above are
inferred from directory structure and may differ.
