# Architecture note: support-desk inbound pipeline (#877)

**Status:** shipped (models + webhook + workflows #879; UI in #878)  
**Naming:** `SupportCase` — never “ticket” (ticketing domain is separate).

After persist, inbound emits Inngest `support/case.inbound` for new-case notify,
auto-ack, and keyword triggers. SLA breach and idle scans are separate crons —
see `docs/runbooks/support-alerts.md` and `src/inngest/support-workflows.ts`.

## Diagram

```text
                    ┌─────────────────────┐
  Internet mail ───▶│ MX: support subdomain│
                    └──────────┬──────────┘
                               ▼
                    ┌─────────────────────┐
                    │ Resend Receiving    │
                    │ (parse + store raw) │
                    └──────────┬──────────┘
                               │ email.received (metadata only)
                               ▼
                    ┌─────────────────────┐
                    │ POST /api/inbound-  │
                    │ email               │
                    │ Svix verify secret  │
                    └──────────┬──────────┘
                               ▼
              ┌────────────────┴────────────────┐
              │ 1. Dedupe RFC 5322 Message-ID   │
              │    UNIQUE SupportCaseMessage    │
              └────────────────┬────────────────┘
                               ▼
              ┌────────────────┴────────────────┐
              │ 2. Fetch body/headers/attach    │
              │    resend.emails.receiving.get  │
              └────────────────┬────────────────┘
                               ▼
              ┌────────────────┴────────────────┐
              │ 3. Sanitize HTML (always)       │
              │    sanitize-html boundary       │
              └────────────────┬────────────────┘
                               ▼
              ┌────────────────┴────────────────┐
              │ 4. Thread-match                 │
              │    In-Reply-To / References     │
              │    or subject [CASE-nnn]        │
              │    RESOLVED reply → reopen OPEN │
              └────────────────┬────────────────┘
                     match?    │    no match
                 ┌─────────────┴─────────────┐
                 ▼                           ▼
        append message              5. Route by rules
        (same SupportCase)          priority ASC:
                                    to_address |
                                    from_domain |
                                    from_email |
                                    subject_keyword
                                           │
                                           ▼
                                    6. Fallback General
                                           │
                                           ▼
                                    7. CRM auto-link
                                    fromEmail→CrmContact
                                    → subjectKind/Id
                                           │
                                           ▼
                                    8. Attachments
                                    Resend URL→UploadThing
                                    store URL refs only
                                           │
                                           ▼
                                    create SupportCase +
                                    SupportCaseMessage
```

## Modules

| Path | Role |
|---|---|
| `src/app/api/inbound-email/route.ts` | Webhook entry (GET health / POST handle) |
| `src/lib/support/inbound.ts` | Orchestration |
| `src/lib/support/dedupe.ts` | Message-ID decisions (pure) |
| `src/lib/support/thread.ts` | Case token + reopen rules (pure) |
| `src/lib/support/routing.ts` | Queue rule evaluation (pure) |
| `src/lib/support/sanitize.ts` | HTML security boundary |
| `src/lib/support/attachments.ts` | UploadThing by URL |
| `src/lib/support/crm-link.ts` | CrmContact linkage |
| `src/lib/support/queues.ts` | Default queue seed |

## Idempotency

Resend may retry webhooks. `SupportCaseMessage.messageId` is **UNIQUE** from
day one. Concurrent inserts surface Prisma `P2002` and are ack’d as duplicate.

## Out of scope

- Organizer UI / case list (#878)
- SLA alerts / assignment workflows (#879)
- IMAP/POP (POP rejected; IMAP demand-gated later)
- AI triage
