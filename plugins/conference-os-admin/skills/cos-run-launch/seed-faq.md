# Seed FAQ set

Default FAQ items for `cos-run-launch` via `upsert_faq`. Edit answers for your
event. Prefer `isPublished=false` until the human clears the pre-publish
checklist unless they request public FAQs earlier.

Replace `{{…}}` placeholders before writing.

## Items

### 1. Dates and location

- **category:** General
- **question:** When and where is {{event_name}}?
- **answer:** {{event_name}} runs {{start_date}}–{{end_date}} ({{timezone}}) at {{venue_or_virtual}}. Check the event site for the latest schedule.

### 2. Registration

- **category:** Registration
- **question:** How do I register?
- **answer:** Register on the official event site at {{public_event_url}}. Ticket types and prices are listed there. Contact {{support_email}} if you need help with a registration.

### 3. Refunds

- **category:** Registration
- **question:** What is the refund policy?
- **answer:** {{refund_policy_summary}}. For exceptions, email {{support_email}}.

### 4. Code of conduct

- **category:** Policies
- **question:** Is there a code of conduct?
- **answer:** Yes. All participants must follow the event code of conduct published on the event site. Report concerns to {{conduct_contact}}.

### 5. Accessibility

- **category:** Accessibility
- **question:** How do I request an accessibility accommodation?
- **answer:** Email {{support_email}} with your request as early as possible. We will work with you on reasonable accommodations for the venue and program.

### 6. CFP / speakers (if applicable)

- **category:** Program
- **question:** How do I submit a talk?
- **answer:** When the call for papers is open, submit through {{cfp_url}}. Decisions are communicated by email.

### 7. Recordings

- **category:** Program
- **question:** Will sessions be recorded?
- **answer:** {{recording_policy}}. Availability may vary by session and speaker consent.

### 8. Contact

- **category:** General
- **question:** How do I contact the organizers?
- **answer:** Email {{support_email}}. For urgent day-of issues, use the contact method listed at registration / onsite info.

## Write rules

- One `upsert_faq` per item after batch confirm.
- Do not invent legal policy text — leave placeholders for the human if unknown.
- Do not put Wi-Fi passwords, internal runbooks, or private phone numbers in public FAQs.
