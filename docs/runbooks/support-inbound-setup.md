# Runbook: Support desk inbound email (#877)

**Audience:** operators configuring Resend receiving for ConferenceOS support
cases (`SupportCase` — never “ticket”).

**Agents:** documentation and code only. Do **not** create API keys, edit DNS,
or change Vercel Production env vars. Verify by observation.

Related: [#877](https://github.com/The-AIE/conference-os/issues/877) ·
[#99](https://github.com/The-AIE/conference-os/issues/99) (domain/email) ·
[#97](https://github.com/The-AIE/conference-os/issues/97) (deliverability) ·
[`domain-and-email.md`](./domain-and-email.md) ·
[`docs/architecture-notes/support-inbound-pipeline.md`](../architecture-notes/support-inbound-pipeline.md)

UI for organizers is **#878**. Workflows/alerts are **#879**.

---

## 1. What you get

| Piece | Where |
|---|---|
| Models | `SupportQueue`, `SupportCase`, `SupportCaseMessage`, `QueueRoutingRule` |
| Webhook | `POST /api/inbound-email` (Svix-signed Resend `email.received`) |
| Pipeline | dedupe Message-ID → thread-match → routing → General → CRM link |
| Attachments | Resend download URL → UploadThing; **no blobs in Postgres** |
| HTML | Always `sanitize-html` before store / admin render |

Default queues per event (seeded by `ensureDefaultSupportQueues`):

| Slug | Name | Default fallback? |
|---|---|---|
| `sponsors` | Sponsors | no |
| `tickets` | Tickets (registration purchase help) | no |
| `partners` | Partners | no |
| `general` | General | **yes** |
| `speakers` | Speakers | no |

---

## 2. Subdomain choice (links #99)

Prefer a **dedicated receiving subdomain**, not the apex and not the sending
subdomain if you can avoid it:

| Role | Example | Notes |
|---|---|---|
| App | `app.example.org` | The install's public origin. Not a live host in this file. |
| Sending | `send.example.org` | SPF/DKIM/DMARC for outbound |
| **Receiving (support)** | `support.example.org` | MX → Resend only |

Using a separate receiving subdomain:

- Does not disturb existing MX on the apex or Google/Microsoft workspace.
- Contains reputation / misconfiguration blast radius.
- Lets you publish only Resend’s receiving MX on that name.

Set `SUPPORT_INBOUND_DOMAIN=support.example.com` so default queue addresses
can be generated as `{eventSlug}-{queue}@{domain}`
(e.g. `orbital-sponsors@support.example.com`).

---

## 3. Resend dashboard steps

1. **Domain** — Resend → Domains → add `support.example.com` with
   **receiving** enabled (and sending optional on the same name).
2. **MX** — publish the MX records Resend shows for receiving (priority/value
   from the dashboard; do not invent them).
3. **Webhook** — Resend → Webhooks → Add:
   - URL: `https://<app-host>/api/inbound-email`
   - Event: `email.received`
   - Copy the signing secret into `RESEND_WEBHOOK_SECRET` (same secret can
     serve `/api/webhooks/resend` for bounce/complaint if you prefer one
     endpoint secret per Resend project — or separate webhooks/secrets).
4. **API key** — `RESEND_API_KEY` must allow **receiving** reads
   (`emails.receiving.get` + attachments list) so the handler can pull body
   and attachment download URLs after the metadata-only webhook.
5. **UploadThing** — `UPLOADTHING_TOKEN` for permanent attachment storage.
   Without it, inbound still creates cases; attachments are skipped (logged).

---

## 4. Address-per-queue conventions

| Pattern | Example | How it routes |
|---|---|---|
| Explicit `SupportQueue.inboundAddress` | `sponsors@support.example.com` | Exact `to` / `received_for` match |
| Generated default | `{eventSlug}-speakers@support…` | Same, after seed |
| `QueueRoutingRule` `TO_ADDRESS` | match value = full address | Priority-ordered rules |
| `FROM_DOMAIN` / `FROM_EMAIL` | `acme.com` / `ceo@acme.com` | Sender-based |
| `SUBJECT_KEYWORD` | `booth` | Subject contains |
| No match | — | Event **General** queue (`isDefault`) |

Thread re-attach (no new case):

1. `In-Reply-To` / `References` → existing `SupportCaseMessage.messageId`
2. Subject token `[CASE-42]` → `SupportCase.number` within the event
3. Inbound reply on **RESOLVED** reopens to **OPEN** (CLOSED stays closed)

---

## 5. Verify

```bash
# Health (no secrets leaked)
curl -sS "$NEXT_PUBLIC_APP_URL/api/inbound-email"

# Expect: webhookConfigured / resendApiConfigured booleans
```

Send a test message to a configured queue address, then:

```sql
SELECT number, status, "fromEmail", subject
FROM "SupportCase"
ORDER BY "createdAt" DESC
LIMIT 5;

SELECT "messageId", direction, "bodyHtmlSanitized" IS NOT NULL AS has_html
FROM "SupportCaseMessage"
ORDER BY "createdAt" DESC
LIMIT 5;
```

Replay the same Message-ID (Resend webhook replay) → outcome `duplicate`, no
second row (`SupportCaseMessage.messageId` UNIQUE).

---

## 6. Security notes

- Webhook fails closed without `RESEND_WEBHOOK_SECRET` (HTTP 503).
- Signature failure → 400.
- Inbound HTML is untrusted; only sanitized HTML is stored in
  `bodyHtmlSanitized`. See the security comment block in
  `src/lib/support/sanitize.ts`.
- Never store raw attachment bytes in Postgres (Vercel body limits + size).
