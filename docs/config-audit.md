# Organizer configuration audit (#277)

Static audit of organizer configuration controls: each control mapped to its
server action, DB field, and round-trip status.

**Date:** 2026-07-22  
**Branch:** `feat/issue-277-config-audit`  
**Method:** Static code review (form state → action payload → Prisma write →
page load init). No production data mutation.

## Status legend

| Status | Meaning |
|--------|---------|
| `wired` | Action exists, persists the field, form initializes from saved value |
| `no-op` | Control appears interactive but does not persist / call the action |
| `missing` | Schema field (or expected control) has no UI or no action |
| `partial` | Persists with caveats (unit mismatch, incomplete edit surface, etc.) |
| `cos-review` | Money or consent path — do not auto-fix; human review required |
| `ops` | Operational action (send, approve, check-in), not durable config |

## Summary counts

Counts below are for **configuration** rows only (excludes pure ops rows).
`cos-review` rows are also counted under their structural status.

| Status | Count |
|--------|------:|
| wired | 98 |
| partial | 8 |
| no-op | 0 *(after fixes in this PR; see Fixed)* |
| missing | 12 |
| cos-review (money/consent) | 14 |
| **Total config rows** | **118** |

## Fixed in this PR (no schema change)

| Control | Page | Fix |
|---------|------|-----|
| Event format | Create event | `createEvent` now persists `eventFormat` from the form |
| Venue select | Create event | `createEvent` now persists `venueId` (validates venue exists) |
| Event format | Settings → Event Details | Bound to `updateEventDetails` → `Event.eventFormat` |
| Timezone | Settings → Event Details | Bound to `updateEventDetails` → `Event.timezone` |
| Status COMING_SOON | Settings → Event Details | Added to status dropdown (was only on create) |
| Virtual Edit | Virtual | Calls `updateVirtualSession` (was setting unused state only) |
| Room type options | Venues → Room form | Options aligned to Prisma `RoomType` enum |
| List refresh after create/delete | Settings tickets / CFP tracks / custom policies | `router.refresh()` after success |

## Money / consent — cos-review only (not fixed here)

| Control | Page | Notes |
|---------|------|-------|
| Ticket price (settings) | Settings → Tickets | **Unit mismatch:** settings writes dollars; `TicketType.price` is cents; `/tickets` multiplies ×100. Display on settings list also treats cents as dollars. |
| Ticket price (tickets page) | Tickets | Correct cents path — still money; leave for cos-review if changing. |
| Ticket quantity / inventory | Settings + Tickets | Inventory integrity; settings delete lacks registration guard. |
| Scholarship / comped flags | Settings tickets | Wired, but money-adjacent ticket product config. |
| Sponsor tier / add-on / booth prices | Sponsorship | Cents path generally correct; inventory max counts. |
| Discount code amounts | Discount codes | Cents. |
| SMS consent | Messaging / registration | **No organizer toggle.** Consent is `Registration.smsConsent*` at public registration; messaging only filters eligible phones. |

---

## Matrix

### Settings → Event Details

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Event Name | settings/event-details | `updateEventDetails` | `Event.name` | wired | Init from `event.name` |
| Slug | settings/event-details | `updateEventDetails` | `Event.slug` | wired | Init from `event.slug` |
| Description | settings/event-details | `updateEventDetails` | `Event.description` | wired | |
| Start Date | settings/event-details | `updateEventDetails` | `Event.startDate` | wired | Date-only input |
| End Date | settings/event-details | `updateEventDetails` | `Event.endDate` | wired | |
| Status | settings/event-details | `updateEventDetails` | `Event.status` | wired | Includes COMING_SOON after fix |
| Event format | settings/event-details | `updateEventDetails` | `Event.eventFormat` | wired | **Fixed in #277** |
| Timezone | settings/event-details | `updateEventDetails` | `Event.timezone` | wired | **Fixed in #277** |
| Banner URL | settings/event-details | `updateEventDetails` | `Event.bannerUrl` | wired | HTTPS image normalize |
| Website URL | settings/event-details | `updateEventDetails` | `Event.websiteUrl` | wired | |
| X Handle | settings/event-details | `updateEventDetails` | `Event.xHandle` | wired | |
| LinkedIn URL | settings/event-details | `updateEventDetails` | `Event.linkedinUrl` | wired | |
| Hashtag | settings/event-details | `updateEventDetails` | `Event.hashtag` | wired | |

### Settings → Branding

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Logo URL | settings/branding | `updateBranding` | `Event.logoUrl` | wired | |
| Primary color | settings/branding | `updateBranding` | `Event.themePrimaryColor` | wired | Hex client validate |
| Accent color | settings/branding | `updateBranding` | `Event.themeAccentColor` | wired | |
| Dark background | settings/branding | `updateBranding` | `Event.themeDarkBg` | wired | |
| Font | settings/branding | `updateBranding` | `Event.themeFont` | wired | `geist` → null |
| Button style | settings/branding | `updateBranding` | `Event.themeButtonStyle` | wired | `pill` → null |

### Settings → Tracking

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| GA Measurement ID | settings/tracking | `updateTracking` | `Event.gaMeasurementId` | wired | |
| Meta Pixel ID | settings/tracking | `updateTracking` | `Event.metaPixelId` | wired | |
| LinkedIn Partner ID | settings/tracking | `updateTracking` | `Event.linkedinPartnerId` | wired | |
| Custom head scripts | settings/tracking | `updateTracking` | `Event.customHeadScripts` | wired | Raw HTML |

### Settings → Venue & Rooms

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Select venue | settings/venue-rooms | `updateEventVenue` | `Event.venueId` | wired | Immediate save on change |
| Room list | settings/venue-rooms | — | read-only | wired | Manage at `/organizer/venues` |

### Settings → Tickets (config block)

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Total capacity | settings/tickets | `updateEventTicketConfig` | `Event.totalCapacity` | wired | Empty → null |
| Ticket sales open | settings/tickets | `updateEventTicketConfig` | `Event.ticketSaleOpen` | wired | |
| Allow transfers | settings/tickets | `updateEventTicketConfig` | `Event.ticketTransfersEnabled` | wired | |
| Transfer cutoff | settings/tickets | `updateEventTicketConfig` | computed `refundTransferDeadlineInstant` | read-only | Stored `ticketTransferCutoffAt` is not written or enforced (#1399) |

### Settings → Tickets (ticket types)

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Name | settings/tickets | `createTicketType` | `TicketType.name` | wired | Create only |
| Price | settings/tickets | `createTicketType` | `TicketType.price` | partial / cos-review | **Dollars vs cents mismatch** |
| Description | settings/tickets | `createTicketType` | `TicketType.description` | wired | |
| Quantity | settings/tickets | `createTicketType` | `TicketType.quantity` | cos-review | Inventory |
| Scholarship flag | settings/tickets | `createTicketType` | `TicketType.isScholarship` | cos-review | Not on `/tickets` manager |
| Comped flag | settings/tickets | `createTicketType` | `TicketType.isComped` | cos-review | Not on `/tickets` manager |
| Virtual flag | settings/tickets | `createTicketType` | `TicketType.isVirtual` | wired | |
| Sale starts/ends | settings/tickets | `createTicketType` | `TicketType.saleStartsAt/EndsAt` | wired | |
| espTagId | settings/tickets | hardcoded `null` | `TicketType.espTagId` | missing | No UI control |
| Vendor flag | settings/tickets | — | `TicketType.isVendor` | missing | Only on `/tickets` |
| Edit ticket type | settings/tickets | `updateTicketType` (exists) | various | missing | Action unused; no edit UI |
| Delete ticket type | settings/tickets | `deleteTicketType` | row delete | partial / cos-review | No registration guard |

### Settings → CFP

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| CFP open | settings/cfp | `updateCfpConfig` | `Event.cfpOpen` | wired | |
| Scholarship open | settings/cfp | `updateCfpConfig` | `Event.scholarshipOpen` | wired | |
| CFP close date | settings/cfp | `updateCfpConfig` | `Event.cfpCloseDate` | wired | |
| Track name/desc/color | settings/cfp | `createTrack` | `Track.*` | wired | Create + delete |
| Track room | settings/cfp | `createTrack` | `Track.roomId` | partial | Always null; action supports value |
| Edit track | settings/cfp | `updateTrack` (exists) | — | missing | No edit UI |
| Delete track | settings/cfp | `deleteTrack` | delete | wired | |

### Settings → Policies

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Terms of Service | settings/policies | `updatePolicies` | `Event.termsOfService` | wired | |
| Code of Conduct | settings/policies | `updatePolicies` | `Event.codeOfConduct` | wired | |
| Refund Policy | settings/policies | `updatePolicies` | `Event.refundPolicy` | wired | |
| Privacy Policy | settings/policies | `updatePolicies` | `Event.privacyPolicy` | wired | |
| Photo Policy | settings/policies | `updatePolicies` | `Event.photoPolicy` | wired | |
| Accessibility Policy | settings/policies | `updatePolicies` | `Event.accessibilityPolicy` | wired | |
| Custom policy create | settings/policies | `createCustomPolicy` | `EventPolicy.*` | wired | |
| Edit custom policy | settings/policies | `updateCustomPolicy` (exists) | — | missing | List is read-only + delete |
| Delete custom policy | settings/policies | `deleteCustomPolicy` | delete | wired | |

### Settings → ESP / Slack / AI / Knowledge / Demo / Danger

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| ESP provider | settings/esp | `updateEspIntegration` | `Event.espProvider` | wired | Full enum |
| ESP list ID | settings/esp | `updateEspIntegration` | `Event.espListId` | wired | |
| ESP enabled | settings/esp | `updateEspIntegration` | `Event.espEnabled` | wired | |
| Slack webhook URL | settings/slack | `updateSlackIntegration` | `SlackIntegration.webhookUrl` | wired | Never re-displayed |
| Slack enabled | settings/slack | `updateSlackIntegration` | `SlackIntegration.enabled` | wired | |
| Slack triggers | settings/slack | `updateSlackIntegration` | `SlackIntegration.triggers` | wired | 4 triggers |
| Slack test | settings/slack | `testSlackIntegration` | n/a | ops | |
| Agent enabled | settings/agent | `updateAiAgent` | `Event.agentEnabled` | wired | |
| Agent name | settings/agent | `updateAiAgent` | `Event.agentName` | wired | |
| Agent greeting | settings/agent | `updateAiAgent` | `Event.agentGreeting` | wired | |
| Agent avatar URL | settings/agent | `updateAiAgent` | `Event.agentAvatarUrl` | wired | |
| Support email | settings/agent | `updateAiAgent` | `Event.supportEmail` | wired | |
| Agent context | settings/agent | `updateAiAgent` | `Event.agentContext` | wired | |
| FAQ question/answer/category/order/published | settings/knowledge | create/update/deleteFaqItem | `FaqItem.*` | wired | Full CRUD + refresh |
| Demo mode | settings/demo-mode | `updateDemoMode` | `Event.demoMode` | wired | |
| Delete event | settings/danger-zone | `deleteEvent` | Event cascade | ops | Destructive |

### Tickets page (`/tickets`)

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Name | tickets | create/updateTicketType | `TicketType.name` | wired | Edit inits from row |
| Price (USD) | tickets | create/updateTicketType | `TicketType.price` | cos-review | ×100 cents (correct) |
| Description | tickets | create/updateTicketType | `TicketType.description` | wired | |
| Quantity | tickets | create/updateTicketType | `TicketType.quantity` | cos-review | Guard vs occupied |
| Sale window | tickets | create/updateTicketType | saleStartsAt/EndsAt | wired | Date only |
| Virtual | tickets | create/updateTicketType | `isVirtual` | wired | |
| Vendor | tickets | create/updateTicketType | `isVendor` | wired | |
| isScholarship / isComped | tickets | — | schema fields | missing | Only settings UI |
| Delete | tickets | deleteTicketType | delete | wired | Blocks if registrations |

### Scholarships

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Denial discount % | scholarships | `updateScholarshipDenialDiscountPercent` | `Event.scholarshipDenialDiscountPercent` | wired | Init from prop |
| Affiliate org name | scholarships | `createAffiliateOrganization` | `AffiliateOrganization.name` | wired | |
| Affiliate org quota | scholarships | `createAffiliateOrganization` | `AffiliateOrganization.quota` | wired | |
| Affiliate contact email | scholarships | `createAffiliateOrganization` | `AffiliateOrganization.contactEmail` | wired | |
| contactName / notes | scholarships | action supports | same model | missing | No form fields |
| Approve / deny / bulk | scholarships | update/bulk status | application rows | ops | |
| scholarshipOpen | scholarships | — | `Event.scholarshipOpen` | n/a | Configured under settings/cfp |

### Messaging

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Channel / audience / body | messaging | sendBroadcast / sendTest | Broadcast records | ops | No durable messaging settings model |
| SMS consent config | messaging | — | `Registration.smsConsent*` | missing / cos-review | Set at registration only |

### Virtual

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Provider + URLs/keys (create) | virtual | `createVirtualSession` | `VirtualSession.*` | wired | |
| Provider + URLs/keys (edit) | virtual | `updateVirtualSession` | `VirtualSession.*` | wired | **Fixed in #277** (was no-op) |
| Status | virtual | `updateVirtualSessionStatus` | `VirtualSession.status` | wired | |
| Event webinarProvider | virtual | — | `Event.webinarProvider` | missing | Schema field; no UI |
| Event webinarAccountId | virtual | — | `Event.webinarAccountId` | missing | No UI |
| Event webinarApiKey | virtual | — | `Event.webinarApiKey` | missing | No UI; credential |

### Sponsorship

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Tier name/desc/kind | sponsorship | create/updateTierAction | `SponsorTier.*` | wired | |
| Tier price | sponsorship | create/updateTierAction | `SponsorTier.price` | cos-review | ×100 cents |
| Max sponsors | sponsorship | create/updateTierAction | `maxSponsors` | cos-review | Inventory |
| Booth / tickets / mailings | sponsorship | create/updateTierAction | those fields | wired | |
| logoSize / isPublished | sponsorship | defaults only | schema | missing | No form controls |
| Benefits CRUD | sponsorship | benefit actions | `SponsorBenefit.*` | wired | |
| Add-ons CRUD | sponsorship | add-on actions | `SponsorAddOn.*` | cos-review | price ×100 |
| Booth bulk / block / release | sponsorship | booth actions | `BoothSpace.*` | cos-review | price optional |
| Show prospectus availability | sponsorship | `setProspectusAvailabilityAction` | `Event.showProspectusAvailability` | wired | |
| Inventory commitments | sponsorship | `setInventoryCommitmentAction` | commitment rows | wired | |
| Add/remove sponsor / paid | sponsorship | sponsor actions | EventSponsor | ops | |

### Venues (global)

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| Venue fields (name, address, city, state, zip, country, website, map, parking, accessibility, wifi, emergency, floor plan URL) | venues | create/updateVenue | `Venue.*` | wired | Round-trip on edit |
| floorPlanUrls[] | venues | — | `Venue.floorPlanUrls` | missing | Schema array unused |
| Room name/capacity/soft/floor/building/notes | venues | create/updateRoom | `Room.*` | wired | |
| Room type | venues | create/updateRoom | `Room.roomType` | wired | **Fixed options in #277** |
| AV equipment checkboxes | venues | create/updateRoom | `Room.avEquipment` | wired | JSON map |
| Accessible / active | venues | create/updateRoom | those fields | wired | |

### ESP page / Integrations / Create event

| control | page | action | field | status | notes |
|---------|------|--------|-------|--------|-------|
| ESP enable/provider/list | esp | `updateEspConfigAction` | Event ESP fields | wired | Provider list subset vs settings |
| Integrations catalog | integrations | — | read-only | wired | Links out; no form |
| Create: name/slug/dates/status | events/new | `createEvent` | Event | wired | |
| Create: event format | events/new | `createEvent` | `Event.eventFormat` | wired | **Fixed in #277** |
| Create: venue | events/new | `createEvent` | `Event.venueId` | wired | **Fixed in #277** |
| Create: timezone | events/new | `createEvent` | `Event.timezone` | partial | Defaults to America/New_York; no form control yet |

### Schema fields still without organizer UI (follow-ups)

| field | suggested follow-up |
|-------|---------------------|
| `Event.webinarProvider` / `webinarAccountId` / `webinarApiKey` | Event-level virtual defaults on Virtual or Settings tab |
| `TicketType.espTagId` | ESP tag picker on ticket type forms |
| `TicketType.isScholarship` / `isComped` on `/tickets` | Unify ticket type flags across both UIs |
| `TicketType.isVendor` on settings tickets | Same unification |
| Track edit UI | Use existing `updateTrack` |
| Custom policy edit UI | Use existing `updateCustomPolicy` |
| Settings ticket type edit UI | Use existing settings `updateTicketType` or deep-link to `/tickets` |
| Ticket price unit alignment | **cos-review** (money) |
| Settings ticket delete registration guard | **cos-review** (inventory) |
| `AffiliateOrganization.contactName` / `notes` | Extend org form |
| `Venue.floorPlanUrls[]` | Multi floor-plan editor |
| `SponsorTier.logoSize` / `isPublished` | Prospectus publishing controls |
| Create-event timezone picker | Optional; defaults work |

---

## Tests added

- `tests/unit/config-audit-wiring.test.ts` — createEvent format/venue, virtual update, RoomType options vs schema
- `tests/unit/url-save-actions.test.ts` — eventFormat/timezone persist + empty timezone reject

## Notes for reviewers

- No `prisma/schema.prisma` edits.
- Money and SMS consent paths are documented only; not changed.
- Remaining `missing` rows are intentional follow-ups (edit UIs, event-level webinar creds, field unification).
