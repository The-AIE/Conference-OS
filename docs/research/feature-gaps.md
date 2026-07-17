# Research: Feature Gaps vs. Modern Event Platforms

Generated 2026-07-17 (research agent, web sources). Compared against Swapcard, Whova, Bizzabo, Cvent, Sched, Sessionize, Slido, Luma, Eventbrite, Pretalx. Prioritized for a 1,000–2,000-person practitioner AI/business conference. Actionable items are mirrored in `../BACKLOG.md` (R-1…R-14).

## High value

1. **Sponsor lead capture / retrieval** — booth staff scan attendee badge QRs to capture leads with notes/ratings, export to CRM. ([Swapcard](https://www.swapcard.com/exhibitor-lead-retrieval/), [Whova](https://whova.com/whova-event-app/), [Bizzabo](https://www.bizzabo.com/blog/best-conference-lead-capture-apps)) — the single biggest sponsor-ROI feature; we already have badge QR infrastructure.
2. **Session-level capacity, RSVP/waitlists, attendance tracking** — cap workshops, per-session enrollment, door scans. ([Sched](https://sched.com/support/guide/manage-attendance-by-session/), [fielddrive](https://www.fielddrive.com/blog/event-attendance-tracker-methods))
3. **AI matchmaking + 1:1 meeting scheduler** with bookable slots/locations. ([Swapcard](https://www.swapcard.com/features/event-networking), [b2match](https://www.b2match.com/), [Braindate](https://www.braindate.com/event-networking-platform/))
4. **Live in-session Q&A + polling** — upvotable moderated questions, projected. ([Slido](https://www.slido.com/conferences))
5. **AI session summaries, transcripts, highlight clips** feeding recap pages. ([Swapcard Cortex](https://www.swapcard.com/features/event-ai-agents), [EventHex](https://eventhex.ai/ai-session-recap/))
6. **Self-service check-in kiosks + on-demand badge printing + walk-up registration.** ([Bizzabo](https://www.bizzabo.com/blog/event-registration-badge-printing), [Cvent](https://www.cvent.com/en/products))
7. **Group/corporate registration + self-service ticket transfers.** ([Eventbrite](https://www.eventbrite.com/help/en-us/articles/133701/), [Cvent](https://support.cvent.com/s/communityarticle/Substituting-Registrations))
8. **Native CRM/marketing sync** (HubSpot/Salesforce/Zapier webhooks) for organizers AND sponsors. ([Swapcard](https://www.swapcard.com/platform/integrations))

## Medium value

9. **Gamification** — leaderboard + sponsor passport contest. ([Whova](https://whova.com/blog/leaderboard-gamification-audience-participation/))
10. **Community board / attendee-organized meetups + push announcements.** ([Whova](https://whova.com/whova-event-app/))
11. **Live captioning + real-time translation** — accessibility and increasingly a legal expectation. ([Wordly](https://www.wordly.ai/live-captioning-services), [EAA/ADA guide](https://www.wordly.ai/blog/conference-event-language-access-compliance-guide))
12. **Run-of-show / production schedule + staff & volunteer shift management.** ([Lennd](https://www.lenndapp.com/), [Events.com](https://events.com/blog/run-of-show/))
13. **Sponsorship sales pipeline** — packages, e-sign contracts, invoicing, benefit fulfillment checklists. ([Cvent](https://www.cvent.com/en/event-marketing-management/exhibitor-management), [Eventeny](https://www.eventeny.com/why-eventeny/))
14. **Referral / ambassador ticketing** — tracked links for speakers/sponsors/attendees. ([Luma](https://help.luma.com/p/event-referrals))
15. **Registration funnel analytics + abandoned-checkout recovery + UTM attribution.** ([Bizzabo](https://www.bizzabo.com/blog/how-to-build-an-event-registration-process))
16. **Code-of-conduct incident reporting workflow** (web + SMS, triage queue). ([DevOpsDays](https://devopsdays.org/events/2025-london/conduct), [PyCon procedure](https://github.com/python/pycon-code-of-conduct/blob/master/Staff%20Procedure%20for%20incident%20handling.md))
17. **Speaker availability constraints + organizer-side conflict engine.** ([Pretalx](https://pretalx.com/p/about/), [Sessionize](https://sessionize.com/features))

## Lower value (line in the spec, not a sprint)

18. Certificates of attendance / CPD ([Sched](https://sched.com/continuing-education-professional-development-conference-software/)) · 19. Interactive expo floor plan w/ booth selection ([Cvent](https://www.cvent.com/en/event-marketing-management/exhibitor-management)) — *promoted to scope 2026-07-17 (F-23) per Mark* · 20. Hotel room blocks ([Cvent](https://www.cvent.com/en/event-management-software/housing-travel-management)) · 21. Wearable smart badges/heatmaps ([Bizzabo Klik](https://www.bizzabo.com/event-management-software/klik-smart-event-badges)) · 22. Speed networking/roundtables ([Braindate](https://www.braindate.com/event-networking-platform/))

## Takeaways

(a) Sponsor stack must *pay sponsors back*: lead retrieval + CRM sync + gamified booth traffic = the renewal-revenue trifecta. (b) Day-of throughput (kiosks, session capacity) is the most common failure at 1–2k scale. (c) The AI-native position (chat agent, MCP, matchmaking, summaries, "plan my day" concierge) is where Conference OS can lead rather than catch up.
