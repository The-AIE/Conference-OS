# Pre-publish checklist

Editable gates for `cos-run-launch`. Mark each item during the run. **Critical**
items must pass (or be explicitly waived by the human with a written note)
before recommending PUBLISHED.

## Critical

| ID | Item | How to verify | Status |
|----|------|---------------|--------|
| L1 | Event name, slug, timezone, start/end dates correct | `get_event_info` + human confirm | ☐ |
| L2 | Status is intentional (DRAFT / COMING_SOON / PUBLISHED) | `get_event_info` | ☐ |
| L3 | Public URL tested signed-out (`/events/<slug>`) | Human browser check | ☐ |
| L4 | Support / contact path present | Event support email or FAQ | ☐ |
| L5 | Ticket inventory ready **or** registration intentionally closed | Organizer UI / human | ☐ |
| L6 | Policies present if registration is open (privacy, CoC, refunds as applicable) | Organizer UI — versioned | ☐ |
| L7 | Payment mode matches intent (test vs live Stripe) | Human — never assume live | ☐ |
| L8 | Deployment points at the intended database (not a shared prod accident) | Operator confirm | ☐ |

## Strongly recommended

| ID | Item | How to verify | Status |
|----|------|---------------|--------|
| R1 | Venue and rooms entered | Venue tools / organizer UI | ☐ |
| R2 | Seed FAQ published or staged | `search_faq` / FAQ list | ☐ |
| R3 | CFP open window set if accepting talks | `get_event_info` cfp fields | ☐ |
| R4 | Branding / theme applied | Human visual check | ☐ |
| R5 | Agent / knowledge base basics if agentEnabled | Organizer settings | ☐ |
| R6 | Organizer team access (Clerk roles / mcpAdmin) | `/organizer/admin/mcp-access` | ☐ |

## Optional by format

| ID | Item | Applies when |
|----|------|--------------|
| O1 | Virtual session URLs | Virtual / hybrid |
| O2 | Sponsor tiers draft | Selling sponsorship |
| O3 | Scholarship window | Scholarships offered |

## Publish recommendation

Only emit **ready to publish** when all Critical items are ☑ or waived with a
named human owner. Otherwise list blockers and stop.
