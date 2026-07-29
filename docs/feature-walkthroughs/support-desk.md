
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
| 2b | Sortable queue + tags + snooze + saved views. | Click column headers to sort server-side; filter by tag or snooze; save the current filters as a personal or shared view. Auto-ack templates edit in Settings (#891). | 12 |
| 2 | Case list filters (status / assignee). | Filter by open, status, or assignee. Empty state explains how to land a case: email the queue address. | 8 |
| 3 | Case detail — thread + CRM sidebar. | Full thread shows inbound and outbound messages. The sidebar shows linked CRM contact and role context when inbound auto-linked the sender. From the CRM person or org profile, **Support history** lists that contact’s cases (open count · total) with links back to each case (#888). | 12 |
| 4 | Reply box. | Replies go through Resend with In-Reply-To, References, and a `[CASE-nnn]` subject token so the sender’s client keeps one thread. First reply stamps first-response time. | 12 |
| 5c | Presence banner. | Other organizers viewing or replying show as “Alex is replying…”; send is blocked if the thread changed while drafting (#894). | 8 |
| 5 | Status + assignee. | Lifecycle is OPEN → PENDING → RESOLVED → CLOSED. Assignee picks from event members with a linked Clerk user. Assignment emails the new assignee (when the queue has email updates enabled). | 8 |
| 5b | Internal notes (amber panel). | Organizers leave private notes with @mentions. Mentions email the teammate; notes never leave the system on outbound replies (#890). | 10 |
| 6 | Settings — queues and routing. | Create or edit queues (inbound address, SLA minutes). Routing rules are priority-ordered (lower wins): to address, from domain, from email, or subject keyword. | 12 |
| 5 | Status + assignee. | Lifecycle is OPEN → PENDING → RESOLVED → CLOSED. Assignee picks from event members with a linked Clerk user. | 8 |
| 6 | Settings — queues and routing. | Create or edit queues (inbound address, SLA minutes). Routing rules are priority-ordered (lower wins): to address, from domain, from email, or subject keyword. Per-queue **CSAT on resolve** is default off (#893). | 12 |
| 7 | CSAT rollup on Support home. | When CSAT emails have been sent, average score and response rate appear by queue and assignee. | 8 |

## Operator notes

- **Inbound setup:** `docs/runbooks/support-inbound-setup.md` (Resend receiving + webhook).
- **Architecture:** `docs/architecture-notes/support-inbound-pipeline.md`.
- **Workflows:** #879 (SLA, auto-ack, keyword triggers). **Out of scope:** AI suggested replies (F-38), attendee-facing portal.
- If Resend is unset, send fails with a clear error — do not present outbound as active.
- Never render raw inbound HTML; only `bodyHtmlSanitized` after the sanitize boundary.

## What threading looks like to the sender

1. They email `sponsors@…` (or another queue address).
2. Organizer replies from Support; subject becomes `Re: [CASE-42] …` (token preserved).
3. Their client groups the reply with the original via Message-ID / In-Reply-To / References.
4. Their reply-all returns to the same SupportCase via those headers or the `[CASE-nnn]` token.

---

# Feature walkthrough: Support desk workflows (#879)

**Audience:** organizers and agents verifying alerts, SLA, auto-ack, and keyword rules.  
**Naming:** cases are **SupportCase** — never “ticket” (ticketing is a separate domain).  
**UI:** organizer support routes are owned by **#878**. This doc covers **workflows** only.

Related: inbound pipeline (#877) · [`docs/runbooks/support-alerts.md`](../runbooks/support-alerts.md) · [`docs/runbooks/support-inbound-setup.md`](../runbooks/support-inbound-setup.md)

---

## What fires where

| Workflow | When | Channels | Idempotency |
| **New-case notify** | First inbound creates a case | Slack + Discord (if enabled) + optional queue-owner email | `support-case-new:{caseId}` delivery claim |
| **Auto-ack** | First inbound of a **new** case, human sender | Resend email to the requester | `SupportCaseMessage.messageId = support-auto-ack/{caseId}` |
| **Keyword triggers** | Every inbound (subject + body) | Priority bump and/or queue move | Pure data rules; applied once per process run |
| **SLA breach** | Cron every 15 min: `OPEN`, past `queue.slaMinutes`, no `firstResponseAt` | Slack + Discord + optional owner email | DomainEvent `support.sla_breach.alerted` + `support-sla-breach:{caseId}` |
| **Idle nudge** | Daily cron: `PENDING`, no inbound for N days | Slack + Discord + owner email | DomainEvent `support.idle_nudge.sent` |
| **Idle auto-close** | Daily cron: `PENDING`, no inbound for M days | Status → `CLOSED` | DomainEvent `support.idle_autoclose` |

Inngest registration: `src/inngest/support-workflows.ts` → `src/inngest/functions.ts`.

---

## SLA semantics

- Clock starts at `SupportCase.createdAt`.
- Clock **stops** when an organizer sends an OUTBOUND reply that stamps `firstResponseAt` (UI/outbound in #878).
- Auto-ack does **not** stamp `firstResponseAt` (machine reply is not a human first response).
- Queue window: `SupportQueue.slaMinutes` (defaults seeded with default queues; null = no SLA scan).
- Breach alert fires **once** per case for the current first-response wait.

---

## Auto-ack templates

Default body (placeholders: `{{caseNumber}}`, `{{caseToken}}`, `{{eventName}}`, `{{queueName}}`, `{{subject}}`):

```text
Thanks for contacting us. We received your message and opened support case {{caseToken}}.

Please keep {{caseToken}} in the subject line of any replies so we can keep the conversation together.

— {{eventName}} ({{queueName}})
```

### Loop guards (mail storms)

Auto-ack is **suppressed** when any of the following hold:

1. Not a new case (subsequent inbound on the thread).
2. Auto-ack already stored for the case.
3. From address looks automated (`noreply@`, `mailer-daemon@`, `bounce@`, …).
4. Headers: `Auto-Submitted` (≠ `no`), `Precedence: bulk|junk|list`, `X-Auto-Response-Suppress`, `List-Id`.
5. Per-queue `autoAckEnabled: false`.

See the RFC 3834 comment block in `src/lib/support/rules.ts`.

---

## Keyword triggers (DATA, not code)

Rules are JSON on `EventIntegration` (`integrationId = "support-workflows"`), not `if (subject.includes("refund"))` branches in app code.

Built-in defaults (overridable):

| Keywords | Priority | Target queue slug |
|---|---|---|
| `refund` | HIGH | `tickets` |
| `chargeback` **or** `dispute` | URGENT | `tickets` |
| `visa letter` **or** `invitation letter` | HIGH | (stay) |

Example config snippet:

```json
{
  "enabled": true,
  "defaults": {
    "autoAckEnabled": true,
    "idleNudgeDays": 7,
    "idleAutoCloseDays": 14,
    "keywordTriggers": [
      {
        "keywords": ["refund"],
        "setPriority": "HIGH",
        "targetQueueSlug": "tickets"
      }
    ]
  },
  "queues": {
    "sponsors": {
      "ownerEmail": "sponsors@example.com",
      "autoAckEnabled": true,
      "idleNudgeDays": 5,
      "idleAutoCloseDays": null
    }
  }
}
```

Store via `EventIntegration` row for the event (`integrationId: "support-workflows"`, non-secret `config` JSON). #878 settings UI should edit this shape; until then, seed/script is fine.

---

## Idle defaults

| Setting | Default | Notes |
| `idleNudgeDays` | 7 | `0` disables nudges |
| `idleAutoCloseDays` | 14 | `null` or `0` never auto-closes |

Only **PENDING** cases are considered. “No inbound” is measured from the latest `SupportCaseMessage` with `direction = INBOUND`.

---

## Owner email

Optional per-queue `ownerEmail` in config. Fallback: `Event.supportEmail`. If neither is set, channel alerts still fire; owner email is skipped.

---

## Quick verification checklist

1. Create a case via inbound (or seed) → Slack/Discord receive “New support case [CASE-n]” when integrations are enabled.
2. Subject contains `refund` → case priority becomes HIGH and queue moves to Tickets (if that queue exists).
3. Human sender gets one auto-ack with `[CASE-n]`; second inbound does not auto-ack.
4. `noreply@…` or `Auto-Submitted: auto-replied` never auto-acks.
5. Leave a case OPEN past `slaMinutes` with null `firstResponseAt` → one SLA alert on the next 15-minute cron (or invoke `runSlaBreachScan` in a dev shell).
6. PENDING case with stale inbound → idle nudge, then auto-close after the close threshold.


## CRM deliverables (#895)

Speaker/sponsor owed items live as CrmDeliverable on CRM profiles. Chaser emails (PR2) open support cases; mark RECEIVED manually. See docs/runbooks/crm-deliverables.md.
