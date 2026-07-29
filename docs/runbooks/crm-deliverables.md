# CRM deliverables & chasers (#895)

## Design decisions (settled 2026-07-28)

1. **`CrmDeliverable` is the canonical deliverables system.** `CrmTask` remains organizer-internal to-dos (we act). Deliverables are what the **contact owes us** and may be chased by email.
2. **Absorbs F-6.** `AssetDeadline` was never built. Speaker asset deadlines (slides/headshot/bio) ship as `CrmDeliverable` rows on speaker subjects. Default chaser cadence intent is **7 / 3 / 1 days before due** (implemented fully in chaser PR2).
3. **Benefit-driven generation** uses `CrmDeliverableTemplate.sponsorBenefitId` + optional `CrmDeliverable.eventSponsorId` / `sponsorBenefitId`. **Not** auto-coupled to `SponsorBenefitStatus.used`.
4. **Kinds:** `ASSET` (file/text) and `DECISION` (choose/confirm).
5. **Intake is manual-mark only** — no auto-RECEIVED on inbound reply.
6. **Cross-role rollup** on person/org profiles via subject refs + eventSponsorId.

## Operator flow (PR1 — core)

1. Open CRM person/org profile → **Deliverables** section.
2. Add items manually, or apply **Speaker pack** template (SPEAKER subjects).
3. For sponsors: create benefit-keyed templates, then **generate** from the EventSponsor tier benefits (status independent of benefit checklist).
4. Mark items **RECEIVED** / **WAIVED** / **OVERDUE** from the profile (or later from a support case).

## Chasers (PR2)

Inngest cron scans `PENDING` deliverables with `dueAt` and `reminderCadenceDays`, sends loop-guard-safe emails, may open/link a `SupportCase`, escalates to `OVERDUE` + Slack.

## Testing

```bash
npx vitest run tests/unit/crm-deliverables.test.ts
```

Mark CSAT/support loop guards still apply when chasers send mail — never email automation addresses.
