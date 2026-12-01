# PR #573 inventory notice screenshots

Captured on 2026-12-01 from the local production build of `5e84a7e3`, with a disposable PostgreSQL database and synthetic event data. No product source changed during capture.

The existing `playwright.config.ts` desktop and mobile projects ran sequentially. Each checked the complete notice text before taking a viewport screenshot. Desktop: 1280 × 800. Mobile: 390 × 844. All three Playwright checks passed (setup and two browser projects).

| Flow | Desktop | Mobile |
| --- | --- | --- |
| Registration, “Request invoice” selected | [Invoice desktop](invoice-desktop.png) | [Invoice mobile](invoice-mobile.png) |
| New group registration | [Group desktop](group-desktop.png) | [Group mobile](group-mobile.png) |

The notice is visible in full at both widths. The screenshots retain the normal cookie-consent banner and sticky site chrome. They cover the public invoice and group registration flows; they do not represent an authenticated organizer session.

AGENTS.md, “Pull requests,” requires: “For UI changes include screenshots at desktop and mobile widths.” It contains no text-only exception.
