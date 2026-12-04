# Research: What Users Love & Hate About Event Platforms

Generated 2026-07-17 (research agent; G2, Capterra, TrustRadius, Trustpilot, PissedConsumer, BBB, comparison blogs). Covers Cvent, Bizzabo, Hopin/RingCentral, Whova, Swapcard, Sched, Eventbrite, Luma, Sessionize, pretalx, EventMobi. This file preserves the historical product-principle analysis; current planning and status live in GitHub issues and milestones. Caveat: G2/Capterra skew positive; Trustpilot/PissedConsumer skew to billing disputes; several comparison posts are competitor-authored — used for quoted user reviews, not verdicts.

## Top hates (→ design implication)

1. **Predatory contracts & auto-renew traps** (Cvent — reportedly sued ~200 companies over contracts; Whova refund refusals) → month-to-month/per-event pricing, self-serve cancellation, no silent auto-renew. ([PissedConsumer](https://cvent.pissedconsumer.com/review.html), [Trustpilot](https://www.trustpilot.com/review/www.cvent.com))
2. **Opaque quote pricing + surprise renewal hikes**; day-of-critical features as $$$ add-ons (Cvent $950→$2,500; Whova $2k for unlimited doc uploads) → public calculator pricing; day-of essentials in base tier. ([G2 Sched](https://www.g2.com/products/sched/reviews?qs=pros-and-cons), [LineUpr](https://lineupr.com/en/blog/whova-event-app-pricing-review))
3. **Support that vanishes at crunch time** (Eventbrite "useless AI bots"; RingCentral 45 days to activate) → human escalation with event-week SLA. ([Comus](https://comus.io/event-management/eventbrite-reviews-summary-fees-payouts/), [Capterra Hopin](https://www.capterra.com/p/10010919/Hopin-Events/reviews/))
4. **Day-of technical failures** during high-traffic moments (Swapcard, Hopin) → load-test the 9am-keynote spike; offline-first agenda; status page.
5. **Notification spam + platform self-marketing at attendees** (Whova's signature complaint) → quiet-by-default, attendee-controlled preferences, zero self-promotion. ([G2 Whova](https://www.g2.com/products/whova/reviews?qs=pros-and-cons))
6. **Clunky enterprise UX / weeks of setup** (Cvent, Whova, Bizzabo) → configurable in an afternoon; agent-driven scaffolding is the wedge. ([TrustRadius Cvent](https://www.trustradius.com/products/cvent-event-management/reviews/all))
7. **Rigid templates, weak branding** (Bizzabo "rigid," EventMobi keeps its own branding) → full theming + white-label by default. ([G2 Bizzabo](https://www.g2.com/products/bizzabo/reviews?qs=pros-and-cons), [G2 EventMobi](https://www.g2.com/products/eventmobi/reviews?qs=pros-and-cons))
8. **Data export friction / lock-in** (Swapcard cumbersome exports; Bizzabo manual Excel) → one-click full-fidelity export (CSV + API + webhooks) of everything — make it marketing. ([G2 Swapcard](https://www.g2.com/products/swapcard/reviews?qs=pros-and-cons), [Ticket Fairy on portability](https://www.ticketfairy.com/blog/data-portability-in-event-technology-why-it-matters-how-to-assess-it))
9. **Payout holds & fee games** (Eventbrite holds funds till post-event; Luma per-message fees) → Stripe-direct so organizers own the money flow; flat fee, no percentage skim. ([Comus](https://comus.io/event-management/eventbrite-reviews-summary-fees-payouts/), [Ticket Tailor](https://www.tickettailor.com/blog/luma-reviews-summary-pros-cons))
10. **Platform mortality** (Hopin $7.75B → sold; Attendify vanished) → data-portability guarantee, open formats. ([TechCrunch](https://techcrunch.com/2023/08/02/hopin-ringcentral/))

## Top loves (→ design implication)

1. **Personal agenda building** w/ real-time change pushes (Whova, Sched) → my-agenda is the attendee home screen; push deltas ("your 2pm moved rooms").
2. **Networking that gets used** — rich profiles + QR contact exchange (Whova, Swapcard).
3. **AI matchmaking that feels organic** (Swapcard) → concierge agent that *books* intros, not just suggests.
4. **Fast human support** (Swapcard, Bizzabo, Sched, Luma) — the #1 differentiator between loved and hated platforms.
5. **Beautiful low-friction event pages** (Luma set the bar; iOS ~4.9★) → match Luma polish, add conference depth. ([Ticket Tailor](https://www.tickettailor.com/blog/luma-reviews-summary-pros-cons))
6. **Painless QR check-in** "walk-ins in seconds" (Bizzabo, Cvent OnArrival) → sub-5-second offline-capable scans + badge printing.
7. **All-in-one consolidation** (reg → agenda → comms → post-event in one data model).
8. **Deep reporting** (Cvent) → Cvent-grade reporting minus the complexity; natural-language queries are the agent-native answer.
9. **Speaker/CFP workflow** (Sessionize is the de-facto CFP standard; pretalx loved for open source + exports) → consider Sessionize import rather than fighting speaker habits.
10. **Painless last-minute schedule changes** propagating everywhere (Sched) → one edit → web/app/ICS/signage.

## Differentiation opportunities

1. **Trust-first commercial model** — nobody competes on "we won't trap you."
2. **Agent-run event ops** — attack organizer labor, the category's hidden cost.
3. **Attendee-respecting engagement** — flip broadcast to pull (concierge: "what should I see next?").
4. **APIs/portability as product** — "your event is a queryable database you own"; only pretalx comes close.
5. **The Luma-to-conference gap** — Luma polish + multi-track depth for 1–2k events is exactly the Conference OS wedge.
