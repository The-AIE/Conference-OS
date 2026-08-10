/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Plain-text snapshot of the in-repo Terms of Service template
 * (`src/app/(public)/terms/page.tsx` TermsTemplateFallback).
 *
 * Used when an organization has not published an OrganizationLegalDocument
 * override for TERMS. Acceptance rows must store a permanent copy of exactly
 * what the registrant agreed to — not a live reference to the source page.
 *
 * Keep this text aligned with the public template; it is the legal snapshot
 * fallback for clickwrap acceptance (#20).
 */

/**
 * Stable "documentUpdatedAt" for the in-repo template (no org doc row).
 *
 * MUST track the "Last updated" date the public terms page shows for the
 * template fallback (`LegalPageShell` DEFAULT_LAST_UPDATED when no override
 * is published). Sibling lanes may bump the template revision date — resolve
 * merge conflicts on this one constant to match the terms page.
 */
export const TERMS_TEMPLATE_DOCUMENT_UPDATED_AT = new Date(
  '2026-07-26T00:00:00.000Z'
);

/**
 * Full plain-text body of the in-repo Terms of Service template.
 * Placeholders match the public page (`[ORGANISATION NAME]`, etc.).
 */
export const TERMS_OF_SERVICE_TEMPLATE_TEXT = `Terms of Service

1. Agreement

These Terms of Service ("Terms") govern your access to and use of websites, registration systems, and related services operated by [ORGANISATION NAME] ("we", "us", or "our") in connection with our events (each, an "Event"). By creating an account, registering for an Event, purchasing a ticket, or otherwise using our platform, you agree to these Terms. If you do not agree, do not use the services or purchase tickets.

These Terms are a template. Governing law, liability caps, and consumer rights vary by jurisdiction. Replace placeholders and have counsel adapt this document for [JURISDICTION] before go-live.

2. Eligibility and accounts

You must provide accurate registration information and keep your contact details current. You are responsible for activity under your account and for safeguarding login credentials. We may suspend or terminate access if we reasonably believe you have violated these Terms, misused the platform, or created risk for other attendees or the Event.

3. Ticket purchase and registration

Ticket types, pricing, inclusions, capacity limits, and deadlines are described on the Event registration pages at the time of purchase. Completing checkout (or receiving a confirmed complimentary, scholarship, or sponsored registration) creates a registration for the named attendee only, unless a transfer is completed under our refunds and transfers policy.

- Payment is processed by our payment provider. You authorize us (and the provider) to charge the amount shown at checkout, including any disclosed taxes or fees.
- A confirmation email or in-product confirmation is evidence of registration status, subject to later cancellation, chargeback, or fraud review.
- Promotional codes, group rates, and early-bird pricing may be withdrawn or modified without affecting purchases already completed.
- You must not resell tickets for commercial gain except where we have expressly authorized resale or official transfer.

Refunds, name changes, and transfers are governed by our Refunds & Transfers policy (/refunds), which forms part of these Terms for ticketed Events.

4. Event changes by the organiser

We aim to deliver the Event substantially as advertised, but conference programmes are dynamic. We may change speakers, sessions, venues within the same metro area, schedule, format (in-person, hybrid, or virtual), or ancillary activities when reasonably necessary. Material changes will be communicated through the contact details associated with your registration when practicable.

If we cancel an Event entirely, or postpone it beyond a period set in the refunds policy, your remedies are limited to those described in the Refunds & Transfers policy unless mandatory consumer law provides otherwise.

5. Cancellation by the organiser (individual registrations)

We may cancel a registration and refuse admission if: payment fails or is reversed; registration information is false or incomplete; you violate these Terms or our Code of Conduct; or we reasonably believe your attendance would create a safety, legal, or security risk. Where cancellation is due to your breach or fraud, we may withhold refunds to the extent permitted by law.

6. Acceptable use

You agree not to:

- Disrupt the Event, platform, networks, or other attendees' experience
- Harass, threaten, or discriminate against anyone, or encourage others to do so
- Scrape, crawl, or bulk-export platform data without our written permission
- Probe, scan, or attack the platform; attempt to bypass access controls; or introduce malware
- Use registration data, attendee directories, or messaging tools for spam, unsolicited marketing, or unauthorized solicitation
- Impersonate another person or misrepresent your affiliation with any organisation
- Record private sessions, capture credentials, or share access tokens in violation of Event rules

We may investigate suspected misuse and cooperate with law enforcement when required or appropriate.

7. Photography, audio, and video

Events are typically photographed and may be recorded for documentation, marketing, sponsor reporting, and archival purposes. By attending an in-person or streamed Event, you acknowledge that your image, voice, or likeness may appear in such materials, subject to any photo or recording policy we publish for that Event and applicable law. If you need an accommodation regarding photography or recording, contact [CONTACT EMAIL] before the Event.

8. Intellectual property

Platform software, branding, and Event materials we publish remain our property or that of our licensors. Speakers and sponsors retain rights in their own content unless otherwise agreed. You may not copy, redistribute, or commercially exploit Event content except as we expressly permit (for example, personal use of materials shared with attendees after the Event).

9. Third-party services

Registration, payments, authentication, analytics, streaming, and communications may rely on third-party providers. Those providers have their own terms. We are not responsible for third-party services we do not control, except to the extent required by law.

10. Disclaimers

To the fullest extent permitted by law, the platform and Events are provided on an "as is" and "as available" basis. We do not warrant uninterrupted or error-free service, or that every session, speaker, or networking outcome will meet your expectations. Nothing in these Terms excludes liability that cannot be excluded under applicable law.

11. Limitation of liability

To the fullest extent permitted by law, [ORGANISATION NAME], its officers, employees, agents, and affiliates will not be liable for indirect, incidental, special, consequential, or punitive damages, or for lost profits, lost data, or business interruption, arising out of or related to the platform or an Event.

Where liability cannot be excluded, our aggregate liability arising out of or related to these Terms or an Event is limited to the greater of (a) the amount you paid us for the specific ticket or registration giving rise to the claim, or (b) [LIABILITY CAP AMOUNT], except where mandatory law requires a different standard (including for death or personal injury caused by negligence, fraud, or willful misconduct).

12. Indemnity

You will defend and indemnify [ORGANISATION NAME] against claims, damages, and expenses (including reasonable legal fees) arising from your breach of these Terms, your misuse of the platform, or your unlawful conduct at an Event, to the extent permitted by law.

13. Changes to these Terms

We may update these Terms from time to time. The "Last updated" date will change when we do. Material changes will be highlighted on this page or communicated through reasonable channels. Continued use of the platform or attendance after the effective date constitutes acceptance of the updated Terms, except where local law requires a different consent mechanism.

14. Governing law and contact

These Terms are governed by the laws of [JURISDICTION], without regard to conflict-of-law principles that would require another jurisdiction's law, except where mandatory consumer protections in your place of residence apply. Courts in [JURISDICTION] will have exclusive jurisdiction, subject to those mandatory rights.

Questions about these Terms: [CONTACT EMAIL].
`;
