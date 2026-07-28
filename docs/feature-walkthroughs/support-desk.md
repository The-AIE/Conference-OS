# Support desk — queues, cases, replies, settings

## Meta

| Field | Value |
|---|---|
| **id** | `support-desk` |
| **audience** | Organizer |
| **start route** | `/organizer/events/<slug>/support` |
| **auth** | Clerk admin (or demo event read) |
| **issue** | #878 (UI); inbound models #877 |
| **naming** | **SupportCase** — never “ticket” (ticketing is separate) |

## Success proof

Organizer can open Support, see queues with open counts, filter cases, open a case thread, send a reply (or see a clear Resend-unconfigured error), change status/assignee, and edit queue SLA + routing rules under Settings.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Support desk home — queue cards with open badges. | Support is the email case desk for this event. Each queue (Sponsors, Tickets, Partners, General, Speakers) shows how many open cases need attention. | 8 |
| 2 | Case list filters (status / assignee). | Filter by open, status, or assignee. Empty state explains how to land a case: email the queue address. | 8 |
| 3 | Case detail — thread + CRM sidebar. | Full thread shows inbound and outbound messages. The sidebar shows linked CRM contact and role context when inbound auto-linked the sender. | 12 |
| 4 | Reply box. | Replies go through Resend with In-Reply-To, References, and a `[CASE-nnn]` subject token so the sender’s client keeps one thread. First reply stamps first-response time. | 12 |
| 5 | Status + assignee. | Lifecycle is OPEN → PENDING → RESOLVED → CLOSED. Assignee picks from event members with a linked Clerk user. | 8 |
| 6 | Settings — queues and routing. | Create or edit queues (inbound address, SLA minutes). Routing rules are priority-ordered (lower wins): to address, from domain, from email, or subject keyword. | 12 |

## Operator notes

- **Inbound setup:** `docs/runbooks/support-inbound-setup.md` (Resend receiving + webhook).
- **Architecture:** `docs/architecture-notes/support-inbound-pipeline.md`.
- **Out of scope here:** SLA alert workflows (#879), AI suggested replies (F-38), attendee-facing portal.
- If Resend is unset, send fails with a clear error — do not present outbound as active.
- Never render raw inbound HTML; only `bodyHtmlSanitized` after the sanitize boundary.

## What threading looks like to the sender

1. They email `sponsors@…` (or another queue address).
2. Organizer replies from Support; subject becomes `Re: [CASE-42] …` (token preserved).
3. Their client groups the reply with the original via Message-ID / In-Reply-To / References.
4. Their reply-all returns to the same SupportCase via those headers or the `[CASE-nnn]` token.
