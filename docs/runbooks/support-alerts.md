# Runbook: Support desk alerts & workflows (#879)

**Audience:** operators wiring Slack/Discord and testing SLA / auto-ack safely.  
**Agents:** documentation and code only. Do **not** create production webhooks or change Production env without Mark.

Related: [#879](https://github.com/mrhinkle/conference-os/issues/879) ·
[`support-inbound-setup.md`](./support-inbound-setup.md) ·
[`feature-walkthroughs/support-desk.md`](../feature-walkthroughs/support-desk.md)

---

## 1. Slack / Discord wiring

Support alerts reuse the existing per-event **SlackIntegration** / **DiscordIntegration** webhooks and the **SlackDelivery** / **DiscordDelivery** claim tables.

1. Organizer → Integrations → enable Slack (and/or Discord) with a valid Incoming Webhook URL.
2. Support workflows deliver when the integration is **`enabled`**. They do **not** require a marketing trigger checkbox (schema has no `SUPPORT_*` enum value yet; rows are stored with trigger `ANNOUNCEMENT` for enum validity while the **idempotency key** is always support-scoped).
3. Keys:
   - New case: `support-case-new:{caseId}`
   - SLA breach: `support-sla-breach:{caseId}`
   - Idle nudge: `support-idle-nudge:{caseId}`

Optional owner email: set `queues.<slug>.ownerEmail` on the `support-workflows` EventIntegration config, or set `Event.supportEmail`.

---

## 2. Workflow master switch

`EventIntegration` row:

| Field | Value |
|---|---|
| `integrationId` | `support-workflows` |
| `enabled` | `false` disables all workflows for that event |
| `config` | JSON — see walkthrough for schema |

If the row is missing, workflows run with built-in defaults (auto-ack on, idle 7/14 days, default keyword DATA).

---

## 3. Testing an SLA breach safely

**Do not** point a production webhook at a load-test loop.

Safe path:

1. Use Preview / local with a test Slack workspace webhook.
2. Create an OPEN `SupportCase` with `firstResponseAt = null` on a queue with small `slaMinutes` (e.g. `1`).
3. Either wait for the 15-minute cron (`support-sla-breach-cron`) or call `runSlaBreachScan(new Date())` from a one-off script / Inngest dev server.
4. Confirm **one** Slack/Discord message and one `DomainEvent` name `support.sla_breach.alerted` for that `caseId`.
5. Re-run the scan → `alreadyAlerted` / claim → **no second message**.

To re-test the same case: delete the DomainEvent row and the Slack/Discord delivery rows for `support-sla-breach:{caseId}` (non-prod only).

---

## 4. Silencing alerts

| Goal | Action |
|---|---|
| Silence one event | Set Slack/Discord integration `enabled = false`, **or** `support-workflows` EventIntegration `enabled = false` |
| Silence auto-ack only | `queues.<slug>.autoAckEnabled: false` (or defaults) |
| Silence idle auto-close | `idleAutoCloseDays: null` |
| Silence owner email | Clear `ownerEmail` and `Event.supportEmail` (channels still fire) |
| Global Resend off | Unset `RESEND_API_KEY` (auto-ack + owner email skip; channels still fire) |

---

## 5. Auto-ack loop incident response

If a mail loop is observed:

1. Immediately set `autoAckEnabled: false` on the affected queue (or disable `support-workflows`).
2. Check Resend logs for repeated `support-auto-ack/{caseId}` sends.
3. Confirm the peer is a bot (`noreply`, bounce, OOF). Guards in `src/lib/support/rules.ts` should already suppress; file a bug if a new pattern is missing.
4. Do **not** delete the `support-auto-ack/{caseId}` message row while the loop is active — that row is the per-case suppress flag.

---

## 6. Inngest functions

| ID | Schedule / event |
|---|---|
| `support-case-inbound-workflows` | `support/case.inbound` |
| `support-sla-breach-cron` | `*/15 * * * *` |
| `support-idle-case-cron` | `0 14 * * *` (14:00 UTC daily) |

Registered in `src/inngest/functions.ts`. Local: Inngest Dev Server discovers `/api/inngest`.

---

## 7. Failure modes (quick)

| Symptom | Likely cause |
|---|---|
| No Slack on new case | Integration disabled / decrypt failure / claim duplicate |
| Auto-ack missing | Resend unconfigured; loop guard; not a new case |
| SLA alert twice | DomainEvent missing (rare race) — check delivery keys |
| Keyword no-op | Workflows disabled; empty body/subject; rule keywords too specific |
| Idle no-op | Status not PENDING; no INBOUND message history |
