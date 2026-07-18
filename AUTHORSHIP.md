# Authorship & copyright

ConferenceOS is the proprietary work of **Mark R. Hinkle**. This record documents the human authorship behind the software for copyright, diligence, and licensing purposes.

## Human authorship

The **structure, feature set, and architectural decisions** of ConferenceOS were conceived, directed, decided, and reviewed by Mark R. Hinkle. These include, among others:

- The product concept, scope, and feature priorities (the conference-operations platform and its pillars).
- The **conference-agnostic, multi-event** design (re-deployable for any event; agentic first-run setup).
- The **agent-native** architecture and the MCP server with role-based access control (RBAC).
- The service-layer architecture ("one service layer, three doors": UI, API, MCP).
- The data model / schema design decisions and the additive-schema discipline.
- The event bus as a transactional outbox + Inngest (explicitly chosen over GitHub Actions for the bus).
- The security posture: fail-closed auth, RBAC, MFA for admin/owner roles, encryption-at-rest of sensitive data, consent-first messaging.
- Integration priority and product decisions (e.g., Beehiiv as primary ESP; native registration with Stripe Checkout rather than Payment Links; staging vs. production separation; PWA and accessibility as hard bars).
- The all-rights-reserved / proprietary positioning.

These are the **selection, coordination, arrangement, and structure/sequence/organization** of the system — original human authorship attributable to Mark R. Hinkle, evidenced by the contemporaneous record below.

Implementation code was produced with AI assistance **under Mark R. Hinkle's direction and review**. Consistent with U.S. Copyright Office guidance, AI-generated portions are disclaimed as to independent authorship; the protectable human authorship lies in the architecture, the selection/arrangement, and the human-authored and human-edited material.

## Contemporaneous evidence

The dated record of these decisions lives in:

- `docs/BACKLOG.md` — the decisions log (owner decisions, dated).
- `docs/architecture-notes.md`, `docs/marketing-site-and-profiles-spec.md`, `docs/schema-delta.md` — owner-directed specifications.
- The dated feature backlog and GitHub issues (#1–#105).
- Git history — commits authored by Mark Hinkle, with AI assistance transparently disclosed via `Co-Authored-By` trailers (which supports honest AI-disclosure at copyright registration).

## Ownership & licensing

Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved. Licensed, not sold — see `LICENSE` and `docs/EULA.md`. Contributions are governed by `CONTRIBUTING.md` (intellectual property assigned to Mark R. Hinkle).

*Not legal advice. For copyright registration, disclose AI-assisted portions and identify the human authorship per current USCO guidance; consider assigning the copyright to an IP-holding entity (e.g., Peripety Labs LLC) and consult IP counsel.*
