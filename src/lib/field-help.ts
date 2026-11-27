/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Field-level contextual help registry (docs-as-data).
 *
 * Keyed by form/section + field id (`form.field` or `form.section.field`).
 * Adding help for a field = adding one entry here; components only render
 * `<FieldHelp fieldKey="..." />` and wire `aria-describedby`.
 *
 * Help is hidden by default and revealed only via the field-level "?"
 * popover (`FieldHelp`). Copy is written for the person using the form —
 * organizers or attendees — not developers.
 *
 * `learnMoreKey` is a feature id from `getContextualHelpByFeature`. "Learn
 * more" deep-links into the central manual at
 * `/help/{guide}#{section}` (via `getFieldHelpLearnMoreHref`) and also opens
 * the existing contextual-help panel (#219) for in-context reading.
 */

import { getManualHrefForFeature } from '@/lib/contextual-help';

export const FIELD_HELP_HINT_MAX_LENGTH = 150;

export interface FieldHelpEntry {
  /** Short progressive-disclosure hint (plain active language, ≤ ~150 chars). */
  hint: string;
  /**
   * Optional feature id from the contextual-help route registry. Resolves to a
   * manual deep-link (`/help/{guide}#{section}`) and the in-app help panel.
   */
  learnMoreKey?: string;
}

/**
 * Registry of field help. Phase 1–2 cover event settings proof fields, tickets,
 * CFP, scholarships, and public register. Phase 3 (#723) sweeps remaining
 * always-on form help into the same "?" popover pattern.
 */
export const FIELD_HELP = {
  // --- Event details / settings ---
  'event-settings.name': {
    hint: 'Public name shown on the event site, tickets, and emails. Keep it short and recognizable.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.slug': {
    hint: 'Short link for this event (for example /events/my-summit). Changing it breaks existing links people already have.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.description': {
    hint: 'Short public summary of the event. Visitors see this on the event home page and share previews.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.status': {
    hint: 'Draft stays private. Publish when the public page and registration should go live.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.eventFormat': {
    hint: 'How people attend: in person, online, or both. Separate from event type (conference, dinner, webinar).',
    learnMoreKey: 'event-settings',
  },
  'event-settings.eventType': {
    hint: 'Sets the shape of this event. Conference is multi-session; dinner is seated RSVP; webinar is one online session.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.timezone': {
    hint: 'Timezone for schedule times and downloads. Pick a city zone such as America/New_York so times stay correct.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.totalCapacity': {
    hint: 'Hard cap on confirmed tickets for the whole event. Leave empty for no overall limit.',
    learnMoreKey: 'event-operations',
  },
  'event-settings.ticketSaleOpen': {
    hint: 'When on, the public site accepts ticket purchases. Turn off to pause sales without deleting types.',
    learnMoreKey: 'event-operations',
  },
  'event-settings.externalTicketUrl': {
    hint: 'HTTPS link to Ticket Tailor, Eventbrite, or another ticket page. When set, public Buy/Register buttons open it and native checkout turns off.',
    learnMoreKey: 'event-operations',
  },
  'event-settings.cfpOpen': {
    hint: 'When on, speakers can submit proposals. Turn off to close intake while you review.',
    learnMoreKey: 'event-program',
  },
  'event-settings.cfpCloseDate': {
    hint: 'Last day you accept proposals. Show this date on the CFP page so speakers plan ahead.',
    learnMoreKey: 'event-program',
  },
  'event-settings.scholarshipOpen': {
    hint: 'When on, people can apply for scholarships on the public site. Turn off to stop new applications.',
    learnMoreKey: 'event-operations',
  },
  'event-settings.supportEmail': {
    hint: 'Backup contact when the AI assistant is off or hands off. Visitors see this email when they need a person.',
    learnMoreKey: 'organizer-api',
  },
  'event-settings.visibility': {
    hint: 'Public events appear in listings and search. Private events stay unlisted; only people with the link can open them.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.access-password': {
    hint: 'Optional shared password for invite-only access. Leave blank to keep the current password, if any.',
    learnMoreKey: 'event-settings',
  },

  // --- Activity feed (#790) ---
  'activity.categories': {
    hint: 'Hide noisy categories so the feed shows only the work you care about. Your choices stick for you across sessions.',
    learnMoreKey: 'event-activity',
  },

  // --- Ticket type create (settings → Tickets) ---
  'tickets.name': {
    hint: 'Buyer-facing name for this ticket (for example Early Bird). Keep it clear on the register page.',
    learnMoreKey: 'event-operations',
  },
  'tickets.price': {
    hint: 'Price buyers pay in dollars (for example 99.00). Use 0 for free, scholarship, or complimentary tickets.',
    learnMoreKey: 'event-operations',
  },
  'tickets.description': {
    hint: 'Optional short blurb under the ticket name so buyers know what is included.',
    learnMoreKey: 'event-operations',
  },
  'tickets.quantity': {
    hint: 'How many of this type you can sell. Sales stop when this pool is gone or capacity is full.',
    learnMoreKey: 'event-operations',
  },
  'tickets.roleKind': {
    hint: 'Who this ticket is for (attendee, speaker, staff). Used for email replies and message audience tags.',
    learnMoreKey: 'event-operations',
  },
  'tickets.isScholarship': {
    hint: 'Marks this type for approved scholarship recipients. Usually free and not sold publicly.',
    learnMoreKey: 'event-operations',
  },
  'tickets.isComped': {
    hint: 'Complimentary seat for speakers, staff, or partners. Usually free and assigned manually.',
    learnMoreKey: 'event-operations',
  },
  'tickets.isVirtual': {
    hint: 'Online-only access. Use when this ticket does not include an in-person seat.',
    learnMoreKey: 'event-operations',
  },

  // --- Virtual sessions (#786 link-only) ---
  'virtual.linkOnly': {
    hint: 'When on (1.0 default), the public session page is one Register / Join button to your provider — no in-app player or form.',
    learnMoreKey: 'event-virtual',
  },
  'virtual.registrationUrl': {
    hint: 'Primary public CTA in link-only mode. Paste the provider registration page attendees should open.',
    learnMoreKey: 'event-virtual',
  },
  'virtual.joinUrl': {
    hint: 'Live room or join link. Used when the session is live, or as the CTA when no registration URL is set.',
    learnMoreKey: 'event-virtual',
  },
  'virtual.recordingUrl': {
    hint: 'After the session or event ends, the public page swaps the register/join button for this recording link.',
    learnMoreKey: 'event-virtual',
  },
  'tickets.saleStartsAt': {
    hint: 'Optional start for this type. Leave blank to sell as soon as event ticket sales open. Times use your local zone.',
    learnMoreKey: 'event-operations',
  },
  'tickets.saleEndsAt': {
    hint: 'Optional end for this type. Leave blank to keep selling until event ticket sales close. Times use your local zone.',
    learnMoreKey: 'event-operations',
  },
  'tickets.tierGroup': {
    hint: 'Optional ladder name. Ticket types that share a group unlock in order (early bird → standard). Leave blank if standalone.',
    learnMoreKey: 'event-operations',
  },
  'tickets.tierOrder': {
    hint: 'Position in the ladder group (1, 2, 3…). Must be unique and positive within the group.',
    learnMoreKey: 'event-operations',
  },
  'tickets.tierProgressionRule': {
    hint: 'When the next tier unlocks: only when this tier sells out, or also when its sale window ends. Same rule for the whole group.',
    learnMoreKey: 'event-operations',
  },
  'tickets.transfersEnabled': {
    hint: 'Lets buyers transfer a ticket before check-in. Transfers change who attends and issue a new QR code.',
    learnMoreKey: 'event-operations',
  },
  'tickets.transferCutoff': {
    hint: 'Computed from the event start date (one week before). Shown in the event timezone and cannot be edited here.',
    learnMoreKey: 'event-operations',
  },

  // --- CFP config tracks ---
  'cfp-config.trackName': {
    hint: 'Label for this program track (for example Backend or Product). Speakers pick it when submitting.',
    learnMoreKey: 'event-program',
  },
  'cfp-config.trackDescription': {
    hint: 'Optional one-line summary so submitters know which talks fit this track.',
    learnMoreKey: 'event-program',
  },
  'cfp-config.trackColor': {
    hint: 'Color used on the schedule board and public program so tracks are easy to scan.',
    learnMoreKey: 'event-program',
  },

  // --- Scholarships config ---
  'scholarships.orgName': {
    hint: 'Partner organization that gets a reserved scholarship quota (for example a nonprofit sponsor).',
    learnMoreKey: 'event-operations',
  },
  'scholarships.orgQuota': {
    hint: 'Max approved scholarships counted against this partner. Approvals stop when the quota is full.',
    learnMoreKey: 'event-operations',
  },
  'scholarships.orgContactEmail': {
    hint: 'Optional contact for the partner. Used when you need to confirm quota or share outcomes.',
    learnMoreKey: 'event-operations',
  },
  'scholarships.denialDiscountPercent': {
    hint: 'If set, denied applicants get a one-time percent-off code. Leave blank for a plain denial.',
    learnMoreKey: 'event-operations',
  },
  'scholarships.filterStatus': {
    hint: 'Show only applications in this review state so you can work a focused queue.',
    learnMoreKey: 'event-operations',
  },
  'scholarships.filterCategory': {
    hint: 'Filter by applicant category (student, veteran, and so on) to review similar cases together.',
    learnMoreKey: 'event-operations',
  },
  'scholarships.bulkTicketType': {
    hint: 'Ticket pool used when you approve many applications at once. Required before bulk approve.',
    learnMoreKey: 'event-operations',
  },

  // --- Media registration (#791) ---
  'media.firstName': {
    hint: 'First name for your media badge and correspondence. Use the name you publish under.',
    learnMoreKey: 'event-operations',
  },
  'media.lastName': {
    hint: 'Last name for credentials and check-in. Must match the person covering the event.',
    learnMoreKey: 'event-operations',
  },
  'media.email': {
    hint: 'Work email where we send approval status. Double-check for typos before submitting.',
    learnMoreKey: 'event-operations',
  },
  'media.outlet': {
    hint: 'Publication, network, or platform you represent (for example Wired, independent newsletter).',
    learnMoreKey: 'event-operations',
  },
  'media.roleTitle': {
    hint: 'Your role at the outlet (reporter, editor, producer, photographer, and so on).',
    learnMoreKey: 'event-operations',
  },
  'media.portfolioUrl': {
    hint: 'Optional link to your byline page, portfolio, or outlet masthead so we can verify credentials.',
    learnMoreKey: 'event-operations',
  },
  'media.coverageIntent': {
    hint: 'What you plan to cover (keynotes, product news, a specific beat). Helps us prepare access and briefings.',
    learnMoreKey: 'event-operations',
  },
  'media.datesAttending': {
    hint: 'Which days you expect on site (for example “Day 1 only” or “Oct 12–14”). Free text is fine.',
    learnMoreKey: 'event-operations',
  },
  'media.filterStatus': {
    hint: 'Show only applications in this review state so you can work a focused queue.',
    learnMoreKey: 'event-operations',
  },
  'media.search': {
    hint: 'Search by name, email, outlet, or role. Matching is case-insensitive across the event’s applications.',
    learnMoreKey: 'event-operations',
  },
  'media.reviewNotes': {
    hint: 'Optional internal notes about this decision. Not emailed to the applicant unless you paste them yourself.',
    learnMoreKey: 'event-operations',
  },
  'media.ticketType': {
    hint: 'Comped $0 ticket type this approval draws from. Required — approval creates a real registration on that pool.',
    learnMoreKey: 'event-operations',
  },
  'media.bulkTicketType': {
    hint: 'Ticket pool used when you approve many applications at once. Required before bulk approve.',
    learnMoreKey: 'event-operations',
  },
  'media.sponsoringPartner': {
    hint: 'Optional: link this press application to a media partner’s sponsored credential slots. Leave blank for independent journalist applications.',
    learnMoreKey: 'event-operations',
  },

  // --- Media partner program (#1248) ---
  'media-partner.orgName': {
    hint: 'Publication, network, or company name shown on the public media-partner page and thank-you email.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.website': {
    hint: 'Optional homepage for your organization. Used on the public partner page when approved.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.logoUrl': {
    hint: 'HTTPS URL to a logo image (PNG/SVG preferred). Displayed on your partner page and thank-you email.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.description': {
    hint: 'Short public blurb about your outlet or show. Shown on the partner page after approval.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.contactName': {
    hint: 'Primary contact for partnership logistics. Not shown on the public partner page.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.contactEmail': {
    hint: 'Work email for approval status. Admin-only; never published. Double-check for typos.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.tierId': {
    hint: 'Logo tier covers placement and thank-you email. Email tier adds a commitment to promote the event to your list.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.ctaTitle': {
    hint: 'Optional headline for the call-to-action on your public partner page (for example “Subscribe to our show”).',
    learnMoreKey: 'event-operations',
  },
  'media-partner.ctaUrl': {
    hint: 'Optional destination URL for the CTA button. Leave blank if you only want logo placement.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.ctaLabel': {
    hint: 'Button label for the CTA (defaults to “Learn more” when a URL is set).',
    learnMoreKey: 'event-operations',
  },
  'media-partner.ctaDescription': {
    hint: 'Optional short supporting text under the CTA title on your public page.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.filterStatus': {
    hint: 'Show only applications in this review state so you can work a focused queue.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.search': {
    hint: 'Search by organization, contact name, or contact email. Matching is case-insensitive.',
    learnMoreKey: 'event-operations',
  },
  'media-partner.reviewNotes': {
    hint: 'Optional internal notes about this decision. Not emailed to the applicant unless you paste them yourself.',
    learnMoreKey: 'event-operations',
  },

  // --- Public register ---
  'register.firstName': {
    hint: 'First name printed on your badge and confirmation. Use the name you go by at the event.',
    learnMoreKey: 'public-registration',
  },
  'register.lastName': {
    hint: 'Last name for your ticket and check-in. Must match the person attending.',
    learnMoreKey: 'public-registration',
  },
  'register.email': {
    hint: 'Where we send your ticket, receipt, and event updates. Double-check for typos.',
    learnMoreKey: 'public-registration',
  },
  'register.phone': {
    hint: 'Optional mobile number for text updates. Required only if you opt in to SMS below.',
    learnMoreKey: 'public-registration',
  },
  'register.smsConsent': {
    hint: 'Optional texts for event reminders. Not required to buy a ticket. Reply STOP anytime to opt out.',
    learnMoreKey: 'public-registration',
  },
  'register.communityOptIn': {
    hint: 'Optional. Opt in only if you want community invites by email. Unchecked by default - not required to register.',
    learnMoreKey: 'public-registration',
  },
  'register.ticketType': {
    hint: 'Choose the ticket that matches how you will attend. Availability updates as seats sell.',
    learnMoreKey: 'public-registration',
  },
  'register.discountCode': {
    hint: 'If you have a promo or scholarship code, enter it here and click Apply before checkout.',
    learnMoreKey: 'public-registration',
  },
  'register.paymentMethod': {
    hint: 'Pay by card now, or request an invoice if your company needs a PO and later payment.',
    learnMoreKey: 'public-registration',
  },

  // --- AI agent ---
  'ai-agent.name': {
    hint: 'Display name for the chat assistant visitors see (for example Aiden).',
    learnMoreKey: 'organizer-api',
  },
  'ai-agent.greeting': {
    hint: 'First message people see when they open the chat. Keep it friendly and on-topic.',
    learnMoreKey: 'organizer-api',
  },
  'ai-agent.avatarUrl': {
    hint: 'Optional photo for the chat button and replies. Leave blank to use the assistant\'s first initial.',
    learnMoreKey: 'organizer-api',
  },
  'ai-agent.context': {
    hint: 'Extra notes that guide answers: event facts, tone, and what the assistant should and should not say.',
    learnMoreKey: 'organizer-api',
  },

  // --- Tracking & pixels ---
  'tracking.gaMeasurementId': {
    hint: 'Google Analytics 4 ID (starts with G-). It loads only after a visitor accepts cookies, and only if this install has enabled ga.',
    learnMoreKey: 'event-readiness',
  },
  'tracking.metaPixelId': {
    hint: 'Meta pixel number from Events Manager. Digits only. It loads only after cookie consent, and only if this install has enabled meta.',
    learnMoreKey: 'event-readiness',
  },
  'tracking.linkedinPartnerId': {
    hint: 'LinkedIn Insight Tag partner ID. It loads only after cookie consent, and only if this install has enabled linkedin.',
    learnMoreKey: 'event-readiness',
  },
  'tracking.customHeadScripts': {
    hint: 'Only <script src> tags from approved hosts (Google, Meta, LinkedIn, Stripe). Contact support to add a provider.',
    learnMoreKey: 'event-readiness',
  },

  // --- Attendee profile ---
  'profile.avatarUrl': {
    hint: 'Upload a PNG, JPG, or WebP (max 4MB). Leave blank or remove a custom photo to keep the photo from your sign-in account.',
    learnMoreKey: 'attendee-account',
  },

  // --- Support desk (#878) ---
  'support-desk.csatEnabled': {
    hint:
      'When enabled, resolving a case emails the requester one-tap Great/Okay/Bad rating links. Default off per queue.',
  },
  'support-desk.autoAckEnabled': {
    hint:
      'Sends a templated first response on new cases only; replies and automation senders never trigger it.',
  },
  'support-desk.autoAckTemplate': {
    hint:
      'Placeholders: {{caseNumber}}, {{caseToken}}, {{eventName}}, {{queueName}}, {{subject}}.',
  },
  'support-desk.slaMinutes': {
    hint: 'Target minutes to first organizer reply for cases in this queue. Workflows can alert on breach later; leave blank for no target.',
  },
  'support-desk.matchKind': {
    hint: 'How inbound mail is matched: To address, sender domain, full from email, or a subject keyword. First matching rule wins.',
  },
  'support-desk.routingPriority': {
    hint: 'Lower numbers run first. Use 10 for high-priority routes and 100 for catch-alls. Unmatched mail goes to the default queue.',
  },
} as const satisfies Record<string, FieldHelpEntry>;

export type FieldHelpKey = keyof typeof FIELD_HELP;

export function isFieldHelpKey(key: string): key is FieldHelpKey {
  return Object.prototype.hasOwnProperty.call(FIELD_HELP, key);
}

export function getFieldHelp(key: string): FieldHelpEntry | null {
  if (!isFieldHelpKey(key)) return null;
  return FIELD_HELP[key];
}

/**
 * Manual deep-link for a field's "Learn more" target, or null when the field
 * has no `learnMoreKey` or the feature is not in the contextual-help registry.
 */
export function getFieldHelpLearnMoreHref(fieldKey: string): string | null {
  const entry = getFieldHelp(fieldKey);
  if (!entry?.learnMoreKey) return null;
  return getManualHrefForFeature(entry.learnMoreKey);
}

/** Stable DOM id for `aria-describedby` on the associated control. */
export function fieldHelpDescribedById(fieldKey: string): string {
  return `field-help-${fieldKey.replace(/[^a-zA-Z0-9_-]+/g, '-')}`;
}

export function listFieldHelpEntries(): ReadonlyArray<{
  key: string;
  entry: FieldHelpEntry;
}> {
  return Object.entries(FIELD_HELP).map(([key, entry]) => ({ key, entry }));
}
