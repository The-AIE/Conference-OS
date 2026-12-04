# PR #573 inventory notice screenshots

Captured on 2026-12-01 from the local production build of `5e84a7e3`, with a disposable PostgreSQL database and synthetic event data. No product source changed during capture.

The existing `playwright.config.ts` desktop and mobile projects ran sequentially. Each checked the complete notice text before taking a viewport screenshot. Desktop: 1280 × 800. Mobile: 390 × 844. All three Playwright checks passed (setup and two browser projects).

| Flow | Desktop | Mobile |
| --- | --- | --- |
| Registration, “Request invoice” selected | [Invoice desktop](invoice-desktop.png) | [Invoice mobile](invoice-mobile.png) |
| New group registration | [Group desktop](group-desktop.png) | [Group mobile](group-mobile.png) |

The notice is visible in full at both widths. The screenshots retain the normal cookie-consent banner and sticky site chrome. They cover the public invoice and group registration flows; they do not represent an authenticated organizer session.

AGENTS.md, “Pull requests,” requires: “For UI changes include screenshots at desktop and mobile widths.” It contains no text-only exception.

## Captured-payment cancellation

The fix-round production build was also exercised with a synthetic cancelled group order on disposable PostgreSQL. The browser checked the complete cancellation message and the absence of the “Pay group order” link before each capture. No payment provider was called. The local app and database were stopped after capture.

| Desktop (1280 × 800 viewport) | Mobile (390 × 844 viewport) |
| --- | --- |
| [Cancelled order desktop](refund-desktop.png) | [Cancelled order mobile](refund-mobile.png) |

Both full-page images were visually inspected. The cancellation notice is visible in full at both widths. The normal cookie banner overlaps lower seat controls on mobile, but does not overlap the notice. These images show the public order-management page, not an authenticated organizer session; organizer refund outcomes are verified against persisted activity rows in the PostgreSQL tests.
