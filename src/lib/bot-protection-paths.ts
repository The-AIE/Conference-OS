/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Vercel BotID (#951, #960, #963, #965) `protect` path list — Phase 1
 * highest-risk public flows through Phase 5's remaining pre-auth API
 * routes. Split into its own module (no side effects, safe to import from
 * a test) so `instrumentation-client.ts`'s `initBotId({ protect: ... })`
 * call and the route-contract test in
 * `tests/unit/bot-protection-paths.test.ts` share exactly one source of
 * truth instead of two hand-maintained lists that could silently drift
 * apart.
 *
 * Each `path` is the URL of the PAGE a Server Action is invoked from
 * (Next.js routes the action's POST to the page's own URL), except the
 * API routes (support-chat, plus the 4 Phase 5 entries), each protected by
 * its own endpoint path. Wildcards match the dynamic `[eventSlug]` / token
 * segments.
 *
 * NOTE on "listed here" vs. "actually protected at runtime": being in this
 * list means BotID's client-side challenge CAN attach for at least some
 * callers of that path/method. It does not guarantee every caller gets
 * checked server-side — `/api/subscribe` specifically enforces
 * `assertNotBot()` conditionally (same-origin only; see its own file-level
 * comment and this file's Phase 5 section below for why). Don't assume
 * every entry below means "always enforced" without checking the calling
 * route's own logic.
 *
 * Custom domains (#3, `src/lib/custom-domain-core.ts`'s
 * `mapCustomDomainPath`): middleware REWRITES `event.customDomain` traffic
 * from a short path (e.g. `/register`) to the canonical
 * `/events/{slug}/...` one — a rewrite, not a redirect, so the
 * browser-visible URL a Server Action posts to (and thus the URL BotID's
 * client-side challenge sees) is still the SHORT path. Every
 * customDomain-reachable flow below is listed TWICE — canonical and short —
 * or a custom-domain submission on a real event never gets the client
 * challenge, which is worse than a no-op in production (see
 * `src/lib/bot-protection.ts`'s doc comment). `/api/support/chat` is exempt
 * from the custom-domain rewrite entirely (`src/middleware.ts` explicitly
 * never rewrites `/api/*`), so it only needs its one canonical entry.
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

  // --- Phase 2 (#960) — lower fraud/cost stakes than Phase 1: no per-call
  // spend, no ticket-inventory or money-path exposure. Deferred out of
  // #951 per that issue's own acceptance criteria, not because they don't
  // need protection.
  // CFP submission.
  { path: "/events/*/cfp", method: "POST" },
  { path: "/cfp", method: "POST" }, // custom-domain short path
  // Volunteer signup.
  { path: "/events/*/volunteers", method: "POST" },
  { path: "/volunteers", method: "POST" }, // custom-domain short path
  // Event review / testimonial.
  { path: "/events/*/review", method: "POST" },
  { path: "/review", method: "POST" }, // custom-domain short path

  // --- Phase 3 (#963) — remaining pre-auth public writers surfaced by
  // #960's cross-vendor review, outside that PR's own 3-flow scope.
  // Scholarship application.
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

  // --- Phase 4 (#963 item 2, #965) — GET-mutation reliability bugs (token
  // consumption / verification moved off page-render onto an explicit
  // client-initiated call) plus one more pre-auth writer #965's review
  // surfaced.
  // CFP reviewer-invite claim — moved off GET-triggered page render.
  { path: "/events/*/reviewer-invite/*", method: "POST" },
  { path: "/reviewer-invite/*", method: "POST" }, // custom-domain short path
  // Email verification — moved off GET-triggered page render.
  { path: "/events/*/verify/email", method: "POST" },
  { path: "/verify/email", method: "POST" }, // custom-domain short path
  // Communication preferences (token-authorized, up to 90-day lifetime).
  // Not under /events/* — a single account-level surface, not per-event —
  // so it is not custom-domain reachable and needs no short-path pair.
  { path: "/preferences", method: "POST", exemptFromCustomDomainVariant: true },

  // --- Phase 5 (#963 item 4, #965 finding 3) — the API-route decision.
  // All four entries below are API routes, never rewritten by the
  // custom-domain middleware (same exemption class as /api/support/chat).
  // The first three (notify, csat, push/subscribe) have only
  // same-origin-confirmed callers, so BotID's client-side challenge
  // reliably attaches and the server-side check is unconditional. The
  // fourth (/api/subscribe) is DIFFERENT: it also has a real external
  // cross-origin caller (the separate conferenceos.io marketing site) that
  // can never carry the challenge signal regardless — its server-side
  // check is conditional on Origin. See that route's own file-level
  // comment for the full reasoning; do not assume this entry means
  // unconditional protection the way the other three do.
  // Save-the-date / speaker-interest signup.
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
  // Public contact form (#1123) — same-origin only (contact-form.tsx).
  // Email-send-only path; rate-limited + honeypot + assertNotBot.
  {
    path: "/api/public/contact",
    method: "POST",
    exemptFromCustomDomainVariant: true,
  },
  // Public bug / feedback widget (#2341). Same-origin fetch from
  // BugReporter. Signed-in and demo submissions use a server action and
  // do not depend on this entry.
  {
    path: "/api/public/bug-reports",
    method: "POST",
    exemptFromCustomDomainVariant: true,
  },

  // --- Phase 6 (#791 round 2 review, MEDIUM finding) — media credentials
  // application. submitMediaRegistration() already calls assertNotBot()
  // server-side, but this route was never added to the `protect` list, so
  // BotID's client-side challenge was never wired up for it — either a
  // false block of real applicants (if the server check is later tightened
  // to require the signal) or a false sense of protection today.
  { path: "/events/*/media/apply", method: "POST" },
  { path: "/media/apply", method: "POST" }, // custom-domain short path

  // --- #1248 media partner organization application ---
  { path: "/events/*/media-partners/apply", method: "POST" },
  { path: "/media-partners/apply", method: "POST" },
];
