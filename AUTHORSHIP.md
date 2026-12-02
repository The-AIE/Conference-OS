# Authorship & copyright

ConferenceOS is the original work of **Mark R. Hinkle**, released as open source under AGPL-3.0-or-later. This record documents the human authorship behind the software for copyright, diligence, and licensing purposes.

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
- The licensing positioning (proprietary at inception; relicensed as open source under AGPL-3.0-or-later, #1071).

The **selection, coordination, arrangement, and structure/sequence/organization** of the system are claimed as original human authorship attributable to Mark R. Hinkle. The surviving public evidence for reviewed contributions is the [commit and sign-off history](https://github.com/The-AIE/Conference-OS/commits/main) and [pull-request review history](https://github.com/The-AIE/Conference-OS/pulls); this page does not claim that this public record proves every listed decision contemporaneously.

Implementation code was produced with AI assistance **under Mark R. Hinkle's direction and review**. Consistent with U.S. Copyright Office guidance, AI-generated portions are disclaimed as to independent authorship; the protectable human authorship lies in the architecture, the selection/arrangement, and the human-authored and human-edited material.

## Repository record

The public Git history records authors and sign-offs for each contribution. Current
architecture, product behavior, and contribution rules are documented in
`ARCHITECTURE.md`, `docs/user/`, `AGENTS.md`, and `CONTRIBUTING.md`; executable
code and tests take precedence over prose.

## Ownership & licensing

Copyright (c) 2026 Mark R. Hinkle. Licensed under the GNU Affero General Public License v3.0 or later — see `LICENSE`. Contributions are accepted under the Developer Certificate of Origin (`CONTRIBUTING.md`); contributors keep copyright in their contributions and license them under the same terms.

*Not legal advice. For copyright registration, disclose AI-assisted portions and identify the human authorship per current USCO guidance; consider assigning the copyright to an IP-holding entity (e.g., Peripety Labs LLC) and consult IP counsel.*
