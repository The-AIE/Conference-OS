/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share one BotID protect list between client initialization and route-contract tests, using page
 * URLs for server actions and endpoint URLs for APIs; custom-domain rewrites require both canonical
 * and browser-visible short paths. Listing a path only enables challenge attachment and does not
 * establish unconditional server enforcement, especially for /api/subscribe's external-origin
 * exception.
 */

export interface BotIdProtectedPath {
  path: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** True only for entries the custom-domain path rewrite never reaches. */
  exemptFromCustomDomainVariant?: boolean;
}

export const BOTID_PROTECTED_PATHS: BotIdProtectedPath[] = [
  // Support chat — API route, LLM-backed (real $ cost per bot call).
  // Never rewritten by the custom-domain middleware — one entry only.
  {
    path: "/api/support/chat",
    method: "POST",
    exemptFromCustomDomainVariant: true,
  },
  // Session/schedule signup — signUpForSession, currently the only public
  // mutation on this surface with zero rate-limiting/honeypot otherwise.
  { path: "/events/*/schedule/*", method: "POST" },
  { path: "/schedule/*", method: "POST" }, // custom-domain short path
  // Ticket registration — createRegistration.
  { path: "/events/*/register", method: "POST" },
  { path: "/register", method: "POST" }, // custom-domain short path
  // Group order + group seat claim.
  { path: "/events/*/register/group", method: "POST" },
  { path: "/register/group", method: "POST" }, // custom-domain short path
  { path: "/events/*/register/group/claim/*", method: "POST" },
  { path: "/register/group/claim/*", method: "POST" }, // custom-domain short path
  // Ticket transfer (recipient claim).
  { path: "/events/*/register/transfer/*", method: "POST" },
  { path: "/register/transfer/*", method: "POST" }, // custom-domain short path
  // Sponsor comp-ticket claim.
  { path: "/events/*/sponsor-claim/*", method: "POST" },
  { path: "/sponsor-claim/*", method: "POST" }, // custom-domain short path

  // Protect CFP and volunteer submissions even though they do not directly spend money or reserve
  // ticket inventory.
  { path: "/events/*/cfp", method: "POST" },
  { path: "/cfp", method: "POST" }, // custom-domain short path
  // Volunteer signup.
  { path: "/events/*/volunteers", method: "POST" },
  { path: "/volunteers", method: "POST" }, // custom-domain short path
  // Event review / testimonial.
  { path: "/events/*/review", method: "POST" },
  { path: "/review", method: "POST" }, // custom-domain short path

  // Protect scholarship applications and other public writes before authentication.
  { path: "/events/*/scholarships/apply", method: "POST" },
  { path: "/scholarships/apply", method: "POST" }, // custom-domain short path
  // Virtual session registration.
  { path: "/events/*/virtual/*", method: "POST" },
  { path: "/virtual/*", method: "POST" }, // custom-domain short path
  // Complimentary invite claim.
  { path: "/events/*/invite/*", method: "POST" },
  { path: "/invite/*", method: "POST" }, // custom-domain short path
  // Ticket transfer request (requester side — the confirmation page's
  // "request a transfer link" form; distinct from the claim side above,
  // which is already covered by /register/transfer/*).
  { path: "/events/*/confirmation", method: "POST" },
  { path: "/confirmation", method: "POST" }, // custom-domain short path

  // Protect explicit POST claims and verification calls so GET page rendering never consumes tokens.
  { path: "/events/*/reviewer-invite/*", method: "POST" },
  { path: "/reviewer-invite/*", method: "POST" }, // custom-domain short path
  // Email verification — moved off GET-triggered page render.
  { path: "/events/*/verify/email", method: "POST" },
  { path: "/verify/email", method: "POST" }, // custom-domain short path
  // Communication preferences (token-authorized, up to 90-day lifetime).
  // Not under /events/* — a single account-level surface, not per-event —
  // so it is not custom-domain reachable and needs no short-path pair.
  { path: "/preferences", method: "POST", exemptFromCustomDomainVariant: true },

  // API endpoints bypass custom-domain rewrites and need only canonical entries. Notify, CSAT, and
  // push subscription enforce classification for same-origin callers, while /api/subscribe explicitly
  // exempts known external marketing origins that cannot carry this app's SDK signal.
  { path: "/api/events/*/notify", method: "POST", exemptFromCustomDomainVariant: true },
  // CSAT rating submission — GET is already read-only w.r.t. the token
  // (see that route's own doc comment); only POST records a score.
  { path: "/api/support/csat/*", method: "POST", exemptFromCustomDomainVariant: true },
  // Web-push subscription capture (DELETE requires the same identity check
  // as POST plus row ownership, so it is lower-priority; not added here to
  // keep this PR scoped to the finding as written).
  { path: "/api/push/subscribe", method: "POST", exemptFromCustomDomainVariant: true },
  // Newsletter subscribe. Protected for same-origin calls only
  // (newsletter-signup-form.tsx) — the route itself carries an
  // origin-aware bypass for the known external conferenceos.io
  // marketing-site origins (a real, separate deployment, per
  // docs/runbooks/domain-and-email.md), since BotID's client SDK only
  // ever classifies same-origin fetch/XHR calls and could never see that
  // leg's challenge signal regardless. See that route's own file-level
  // comment for the full reasoning.
  { path: "/api/subscribe", method: "POST", exemptFromCustomDomainVariant: true },
  // Protect same-origin contact submission alongside its rate limit and honeypot.
  {
    path: "/api/public/contact",
    method: "POST",
    exemptFromCustomDomainVariant: true,
  },
  // Attach a challenge to the anonymous bug-report fetch; signed-in and demo submissions use the
  // separate server action.
  {
    path: "/api/public/bug-reports",
    method: "POST",
    exemptFromCustomDomainVariant: true,
  },

  // Attach the client challenge for media applications because server-side assertNotBot cannot
  // reliably classify a flow missing its protect entry.
  { path: "/events/*/media/apply", method: "POST" },
  { path: "/media/apply", method: "POST" }, // custom-domain short path

  { path: "/events/*/community-partners/apply", method: "POST" },
  { path: "/community-partners/apply", method: "POST" },

  // Protect media-partner applications at both canonical and custom-domain paths.
  { path: "/events/*/media-partners/apply", method: "POST" },
  { path: "/media-partners/apply", method: "POST" },
];
