# Premium sponsorship workspace concepts

Status: decision packet for #1215. This document does not authorize implementation, schema, payment semantics, provider configuration, or public copy.

## Decision in one page

Four directions were evaluated against the data and relationships already present on `main`:

1. Event-sponsor portfolio — the event-scoped `EventSponsor` deal is the primary row; company identity, people, tasks, support attention, deliverables, benefits, and payment-recorded state are composed around it.
2. Conversation-first — sponsor cases and messages form a daily action queue with account and deal context.
3. Revenue cockpit — pipeline stage, amount, expected close, paid state, and aggregate sponsorship target drive a secondary analytical view.
4. Deadline board — CRM tasks and sponsor deliverables drive an operational calendar, with benefit completion and event timing as context.

Recommendation: select **event-sponsor portfolio with conversation urgency embedded** as the primary workspace. Select **revenue cockpit** as a secondary mode over the same event-deal rows. Keep deadline behavior as a deal-detail section or filter rather than the primary information architecture.

This recommendation fits the current model without inventing payment terms, probability-weighted forecasting, per-deal ownership, benefit owners/due dates, or automatic inbound-case-to-deal creation.

## Truthful data contract

| Surface            | Current data that may be shown                                                                                                | Missing or incomplete data that must not be implied                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Company and people | `Sponsor`, multiple `OrgPartnerContact` records and roles, `CrmContact`, optional `EVENT_SPONSOR` links                       | `Sponsor.companyName` is a label, not the workspace row identity; sponsor contacts are not guaranteed to be linked to `CrmContact`; participation can be company-level rather than deal-specific |
| Event deal         | `EventSponsor` tier, stage, `pipelineAmountCents`, `expectedCloseAt`, `paid`, notes, add-ons, benefits and deliverables       | Deal owner, explicit next-action field, probability, weighted forecast, per-deal target                                                                                                          |
| Work               | `CrmTask`, `CrmNote`, `CrmActivity`; earliest incomplete task can be the derived next action                                  | No explicit next-action owner/field                                                                                                                                                              |
| Conversation       | Sponsors `SupportQueue`, `SupportCase`, messages, participants, priority, SLA, assignee, status, snooze and CRM subject links | Unknown senders may be unlinked; there is no qualified-case-to-deal promotion action; reply/stale state is derived rather than persisted                                                         |
| Revenue            | Deal amount and expected close, paid flag, tier/add-on prices, aggregate sponsorship revenue target                           | Payment terms, installments, invoice state/due date, probability-weighted forecast, per-deal quota                                                                                               |
| Fulfillment        | `CrmDeliverable` due/status/kind, reminder/chaser case, benefit completion, CRM tasks, event dates                            | Benefit owner/due date, contract signature date, direct asset-receipt model                                                                                                                      |

### Row identity and conversation joins

The workspace is event-scoped. A qualified portfolio row is identified by `EventSponsor.id`, not `Sponsor.id` or company name. If the same `Sponsor` has two `EventSponsor` rows for the event, both render as separate deals; `Sponsor.companyName` may group or label them but must not collapse them. The unqualified/needs-linking section contains open cases whose `SupportCase.eventId` is the current event and whose queue has both `SupportQueue.eventId = currentEventId` and `slug = "sponsors"`, plus current-event sponsor-subject cases that failed the deterministic join below. Both the unqualified query and every join-candidate scan must constrain the case and queue to the current event. The section must not pull in the rest of the support desk, and it never synthesizes a sponsor or deal.

A support case belongs on an event-deal row only when one of these deterministic rules resolves exactly one row. Explicit sponsor subjects take precedence over sender fallback:

1. If the case has `subjectKind = EVENT_SPONSOR`, join it only when its `subjectId` is an `EventSponsor` for the current event. A missing or cross-event subject remains unlinked; it must not fall through to sender matching.
2. If the case has `subjectKind = SPONSOR_CONTACT`, resolve that explicit `Sponsor.id` before any sender fallback. Join it only when the sponsor has exactly one `EventSponsor` row for the current event and normalized-sender links are either absent or resolve only to that same row. Zero current-event deal matches remain unlinked; multiple deal matches or a sender link to a different current-event deal are ambiguous.
3. Only when the case has no explicit sponsor subject may its normalized sender email map through `CrmContact`/`CrmContactLink` to an `EVENT_SPONSOR` subject. Join only when the current-event candidate cardinality is exactly one.

Zero matches remain unlinked. Multiple matches are labeled ambiguous and remain in the unqualified/needs-linking section. The read model must enumerate current-event candidate links, filter to `EVENT_SPONSOR`, and return a deal only when cardinality is exactly one. It must not call the current `resolveCrmLinkForSender` as the portfolio resolver because that inbound helper ranks candidates and selects the first; nor may it pick an arbitrary deal, match only on company name, or count the same case on multiple rows. It must not reuse `countOpenSupportCasesForOrgs` or `listSupportHistoryForCrmSubject` for this join because their email-or-subject behavior can double-count. Deal-row tasks, notes, activities, and deliverables use only `EVENT_SPONSOR` / `EventSponsor.id`; company-level `SPONSOR_CONTACT` work is not copied onto every deal. This workspace creates neither `EventSponsor` nor `CrmContactLink` rows; qualify/link actions remain out of scope.

Revenue terminology must reuse the existing dashboard implementation rather than re-summing fields in the workspace. Deal rows show `pipelineAmountCents`, which is never actual revenue. `getSponsorshipRevenue` defines actual as paid `LEVEL` tier price plus paid add-ons; paid `MEDIA` and `ORGANIZING` tier prices are not included. It defines eligible open pipeline as unpaid deals with positive `pipelineAmountCents` whose legacy stage is null or `LEAD`, `PROSPECT`, `QUALIFIED`, `PROPOSAL`, or `COMMITTED`; `LOST` and `PAID` are excluded. Sponsorship plan is the greater of inventory committed revenue and that eligible open-pipeline amount. The target is the event-level sponsorship `RevenueTarget` row. A target gap is `targetCents - actualCents`, never a per-deal quota; a missing row is “target not set,” while a stored zero is a real zero target.

### Shared representative states

Every concept below renders the same three states:

- New inbound prospect: an unlinked HIGH-priority Sponsors support case from Maya Chen. “Brightforge AI” is sender-provided text, not a sponsor account or deal until an organizer qualifies it.
- Active proposal: Northstar Cloud with an `EventSponsor` in Proposal, amount and expected close, multiple company/deal contacts, an open support thread, and a next CRM task.
- Committed sponsor with overdue follow-up: Veridian Labs in Committed with a past-due task or deliverable. `paid = false` is labeled “payment not recorded,” never “invoice overdue.”

## Concept A — event-sponsor portfolio

Daily job: answer “Which event sponsorship needs attention, from whom, and why?”

Tradeoff: strongest cross-functional context and best current-data fit; requires a focused composition read model spanning sponsorship, support, and CRM providers.

### Overview wireframe

```text
Event sponsorships                                    Attention: 3
--------------------------------------------------------------------------
UNQUALIFIED SPONSOR INQUIRY       New inbound
Maya Chen · “Brightforge AI” sender text · case #1042
Next: qualify before creating or linking a sponsor/deal

NORTHSTAR CLOUD                   Proposal · $25,000 · expected Oct 15
Lena Ortiz · Omar Rahman · open sponsor case
Next: proposal review Friday

VERIDIAN LABS                     Committed · follow-up overdue
Priya Nair · payment not recorded
Logo-pack deliverable/task overdue 3 days
```

### Deal detail wireframe

```text
Northstar Cloud / All Things AI 2027
--------------------------------------------------------------------------
Relationship                    Work and conversation
Primary: Lena Ortiz             Open case: #1038
Other: Omar Rahman              Next task: Review proposal
Stage: Proposal                 Last message: awaiting organizer
Amount: $25,000                 Deliverables: 1 open
Expected close: Oct 15          Payment terms: NOT MODELED
```

Support cases appear as attention counts and a latest-thread row; they deep-link to the existing support detail rather than recreating an inbox. Contacts are labeled company-level unless an explicit `EVENT_SPONSOR` contact link exists. Ambiguous cases stay in the needs-linking section.

Narrow behavior: one prioritized event-sponsorship/inquiry list; deal detail becomes stacked Relationship, Next action, Conversation, Revenue, and Fulfillment sections. The bottom navigation exposes Sponsors, Cases, and Tasks.

Empty/loading/error states:

- Empty: “No event sponsorships or unqualified inquiries yet,” with separate links to the existing sponsor and support surfaces.
- Loading: stable list rows matching the event-sponsor summary shape; do not render fake monetary totals.
- Partial provider error: keep the deal identity and show the failed section as unavailable; never convert a failed support lookup into “zero cases.”

Implementation estimate: medium-large, approximately 6–8 files and 700–1,100 net lines.

Likely ownership:

- New focused sponsorship-workspace read model in its own bounded server module, outside the existing CRM, sponsorship, and support hotspot files.
- Natural shell in the small CRM pipeline route/components.
- Reuse sponsor/deal detail panels and support deep links.
- Do not add composition to `src/lib/crm/local.ts`, `src/lib/crm/local-core.ts`, `src/lib/crm/contact-spine.ts`, `src/lib/mcp-crm.ts`, CRM `actions.ts`, `src/lib/services/sponsorship.ts`, `src/lib/support/crm-history.ts`, `src/lib/support/index.ts`, or the support page.
- Add an architecture-boundary test that fails if the workspace route/components import Prisma or the existing hotspot modules absorb the new orchestration entrypoint.

## Concept B — conversation-first

Daily job: answer “Which sponsor conversation is waiting, stale, or unqualified?”

Tradeoff: clearest action queue and fastest route from inbound interest to follow-up; can over-weight message traffic versus quiet but strategically important accounts.

### Overview wireframe

```text
Sponsor inbox                                        Sort: awaiting us first
--------------------------------------------------------------------------
NEW INBOUND      Maya Chen · unlinked case #1042 · received 22m ago
                 “Could you share the 2027 sponsorship options?”

AWAITING US      Northstar Cloud · Proposal · $25,000
                 Lena Ortiz + Omar Rahman · “Can we confirm the next step?”

STALE 4 DAYS     Veridian Labs · Committed
                 Last organizer message requested logo assets
```

### Conversation detail wireframe

```text
Case #1038 / Northstar Cloud
--------------------------------------------------------------------------
Thread and reply                        Decision context
[inbound/outbound message audit]        Account: Northstar Cloud
[attachments remain references]         People: Lena + Omar
                                        Stage: Proposal
                                        Amount: $25,000
                                        Expected close: Oct 15
                                        Next task: Confirm call
```

Unknown or ambiguous senders remain triage cases and never become sponsors or deals automatically. A qualify/link mutation is not currently available and remains outside this workspace's scope. This is a CRM projection over the existing support model, not a second Sponsors inbox and not a second inbound webhook.

Narrow behavior: Inbox, Accounts, and Tasks bottom navigation; rows show sender/account, state, age, stage, amount and one next action. Opening a row uses the existing support case detail.

Empty/loading/error states:

- Empty: “No sponsor conversations need attention.”
- Loading: preserve ordering space without declaring cases stale.
- Error: do not mark a failed conversation query as all caught up.

Implementation estimate: medium, approximately 5–7 files and 500–900 net lines.

Likely ownership: a focused sponsorship attention query/read model plus CRM-facing components; reuse support case detail and priority/SLA helpers. Do not extend #1602’s queue-home scope.

## Concept C — revenue cockpit

Weekly job: answer “Where is pipeline value concentrated, what is expected to close, and how does the event compare with its sponsorship target?”

Tradeoff: smallest implementation and best executive scan; it does not expose enough conversation and fulfillment context to be the primary daily workspace.

### Overview wireframe

```text
Committed pipeline       Active proposals       Event sponsorship target gap
$50,000                  $25,000                $75,000 vs paid actual

New inquiry              Proposal               Committed
------------------       ------------------     ------------------
Unqualified case         Northstar Cloud        Veridian Labs
No deal/value yet        $25k · close Oct 15    $50k · payment not recorded
```

### Deal detail wireframe

```text
Northstar Cloud / Proposal
--------------------------------------------------------------------------
Pipeline amount: $25,000               Event target gap: $75,000
Expected close: Oct 15                 Weighted probability: NOT MODELED
Primary contact: Lena Ortiz            Deal owner/target: NOT MODELED
Other contact: Omar Rahman             Next task: Review proposal Friday
```

Target variance is event-level only and must never be presented as an individual deal quota. It uses the existing sponsorship revenue dashboard semantics defined above. `paid = false` means “payment not recorded.”

Narrow behavior: stages become stacked summary rows; the selected deal opens a stacked amount/close, people, next action, and attention view.

Empty/loading/error states:

- Empty: “No qualified sponsorship deals yet,” while unqualified cases remain visible in the attention surface.
- Loading: do not temporarily show `$0` totals.
- Error: distinguish unavailable aggregates from genuine zero revenue.

Implementation estimate: small-medium, approximately 4–6 files and 350–650 net lines.

Likely ownership: the small pipeline route/board plus a focused revenue read model that calls the existing `getSponsorshipRevenue` / `buildRevenueDashboard` sponsorship stream instead of reimplementing it.

## Concept D — deadline board

Event-operations job: answer “Which sponsor obligation is due next, and which account or contact is affected?”

Tradeoff: excellent during fulfillment and event-week operations; current data supports tasks and deliverables but not a full obligation/payment system of record.

### Overview wireframe

```text
Overdue     Veridian Labs · logo-pack deliverable/task  due Aug 25 · Priya
Today       Northstar Cloud · CRM task: confirm call    due Aug 28 · Lena
Friday      Northstar Cloud · CRM task: review proposal due Sep 4 · Omar

Triage, not a deadline: Maya Chen · unqualified sponsor case #1042
```

### Obligation detail wireframe

```text
Veridian Labs / logo pack
--------------------------------------------------------------------------
Stage: Committed                        Benefit due dates: NOT MODELED
Deliverable/task: Collect logo pack     Payment milestones: NOT MODELED
Due: 3 days overdue                     Contract signature date: NOT MODELED
Chaser case: available when present     Direct asset receipt: NOT MODELED
```

The first version is explicitly a task-and-deliverable deadline view. It does not infer payment delinquency from `paid = false`.

Narrow behavior: Due, Accounts, and Inbox navigation; one chronological list with overdue first and the account/contact on every row.

Empty/loading/error states:

- Empty: “No open sponsor tasks or deliverables.”
- Loading: preserve date groups without displaying “all complete.”
- Error: keep successfully loaded task groups while labeling unavailable deliverable groups.

Implementation estimate: medium-large, approximately 6–8 files and 600–1,000 net lines.

Likely ownership: a focused read model for obligations that joins CRM task and sponsor deliverable providers; deal-detail panel and filtered board components.

## Recommendation rationale

The primary event-sponsor-portfolio direction follows ConferenceOS’s strongest event-scoped relationship chain: event sponsorship → company and contacts, then composes CRM tasks/activity and support attention. Conversation urgency keeps the daily surface actionable without making email volume the entire CRM. Company remains context; `EventSponsor.id` remains identity.

The secondary revenue cockpit is viable now because `EventSponsor` already has pipeline amount and expected close, and ConferenceOS already computes an aggregate sponsorship target. It remains secondary because probability, owner, and per-deal targets do not exist.

The pattern is consistent with current CRM product guidance:

- Attio models companies, people and deals as connected objects and emphasizes live pipeline/context rather than a single universal board: <https://attio.com/help/reference/industry-guides/sales-led>
- Close treats the inbox as an actionable daily list combining communication, tasks and opportunity reminders: <https://help.close.com/feature-guide/inbox>
- Pipedrive links activities to deals, people and organizations and prioritizes deals by next activity: <https://support.pipedrive.com/en/article/activities> and <https://support.pipedrive.com/en/article/pipeline-view>
- Streak distinguishes one-off follow-up tasks from repeatable saved-view rules and keeps tasks tied to deal/contact context: <https://support.streak.com/en/articles/2563556-follow-up-tasks>

ConferenceOS should borrow that restraint, not their configurable object breadth.

## Selected-direction implementation inventory

If Mark selects the recommendation, convert it into the bounded implementation sequence below with these screens/states:

1. Sponsor attention/deal list: qualified `EventSponsor` rows plus a separate unqualified-or-ambiguous inquiry section.
2. Deal overview: company identity, company/deal contacts, event deal, derived next task, support attention, deliverable/benefit progress.
3. Deal conversation panel: latest deterministically linked cases/messages and deep links to support detail.
4. Revenue secondary mode: stage, amount, expected close and aggregate target gap.
5. Narrow list and deal detail.
6. Empty, loading, partial-provider-error, unknown-inbound, active-proposal/multiple-contact, and committed/overdue states.

The selected direction must be split into bounded children rather than one large PR:

1. Read-model contract and portfolio list, including deterministic case joins, pagination, partial-provider errors, and the architecture-boundary test. This child owns the shared read contract; later children consume it rather than issuing parallel list queries. Maximum: 10 post-authorization database operations per request, independent of portfolio size.
2. Deal detail composition and support deep links. Maximum: 8 post-authorization database operations per request. At most four operations load deal context (core deal, people, next task, and fulfillment) and at most four load conversation context (the linked-case page, batched sender/link candidates, batched current-event candidate validation, and one selected case's message page). The responder accepts at most one `selectedCaseId`; it never loads messages for every linked case. The selected case must be among the current exposed linked-case page or the responder returns no embedded thread and leaves navigation to the existing support detail. Each category is one bounded batch, not a per-case loop; an implementation that cannot meet this allocation must split the response rather than raise the ceiling.
3. Revenue secondary mode reusing the existing revenue-dashboard semantics. Maximum: the current six database operations inside `getSponsorshipRevenue` plus one sponsorship-target lookup; it adds no parallel re-summing query.
4. Narrow/mobile states and final end-to-end coverage. It adds no server data query; any new data need returns to the owning child contract instead of entering this presentation slice.

The shared numeric bounds are decided here:

- Portfolio page: default 50 and maximum 200 `EventSponsor` rows. Order by `(createdAt DESC, id DESC)` and encode both fields in `nextPortfolioCursor`. Request `pageSize + 1`, expose and enrich only the first `pageSize` rows, and set `hasMore: true` plus a cursor from the last exposed row when the lookahead exists. The descending continuation predicate is `createdAt < cursor.createdAt OR (createdAt = cursor.createdAt AND id < cursor.id)`; the lookahead row is never rendered, enriched, or used as the cursor boundary.
- Linked cases per deal: default 25 and maximum 50. Order by `(updatedAt DESC, id DESC)` and encode both fields in `nextCaseCursor`. The single linked-case batch requests `casePageSize + 1`, exposes only the first `casePageSize` rows, and sets `hasMore: true` plus a cursor from the last exposed row when the lookahead exists. The descending continuation predicate is `updatedAt < cursor.updatedAt OR (updatedAt = cursor.updatedAt AND id < cursor.id)`.
- Messages for the one selected linked case: default 50 and maximum 100. Order the response page by `(createdAt DESC, id DESC)` and encode both fields in `nextMessageCursor`. The single message batch requests `messagePageSize + 1`, exposes only the first `messagePageSize` rows, and sets `hasMore: true` plus a cursor from the last exposed row when the lookahead exists. The descending continuation predicate is `createdAt < cursor.createdAt OR (createdAt = cursor.createdAt AND id < cursor.id)`. A UI may reverse the exposed page for chronological display, but it must derive continuation from the descending response boundary and must not materialize the full thread.
- Unqualified/needs-linking page: default 25 and maximum 50 open cases, with both case and queue constrained to the current event, limited to that event's Sponsors queue plus current-event sponsor-subject cases that failed the join. Order by `(updatedAt DESC, id DESC)` and encode both fields in `nextUnqualifiedCursor`. Request `pageSize + 1`, expose only the first `pageSize` rows, and when the lookahead exists emit a cursor from the last exposed row, never the lookahead row. The descending continuation predicate is `updatedAt < cursor.updatedAt OR (updatedAt = cursor.updatedAt AND id < cursor.id)`; silent hiding is forbidden.
- A separate broader open-case candidate scan for portfolio enrichment uses the same stable `(updatedAt DESC, id DESC)` order and encodes both fields in `nextCandidateCursor`. It requests at most 501 rows, exposes at most the first 500 candidates, and when row 501 exists returns `truncated: true` plus a cursor from row 500, never row 501. Its descending continuation predicate is `updatedAt < cursor.updatedAt OR (updatedAt = cursor.updatedAt AND id < cursor.id)`. This cursor must not be reused for the independently paged needs-linking section. Child 1 therefore holds at most 201 portfolio rows including lookahead plus 501 support candidates before page-only enrichment, but it enriches no more than the 200 exposed portfolio rows.
- Child 1 must use bounded database pagination and batch enrichment. It must not call the unbounded `listCrmOrgs`, materialize every event sponsor, or perform per-row support queries.

Each child must preserve the focused read boundary and must not add more composition to the existing subsystem-sized CRM, sponsorship, or support modules. The query maxima above are merge gates, not estimates. Each implementation PR must assert its maximum query count, page/candidate bounds, exact ownership files, and how truncation or partial-provider failure is surfaced.
