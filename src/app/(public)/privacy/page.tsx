/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PRIVACY_POLICY_LAST_UPDATED } from '@/lib/privacy-policy-revision';
import type { Metadata } from 'next';
import { LegalDocumentPage } from '../_components/legal-document-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Privacy Policy — ConferenceOS',
  description:
    'Template privacy policy covering registration data, lawful bases, sponsor sharing, retention, and data-subject rights. Review with counsel before launch.',
};

export default function PrivacyPolicyPage() {
  return (
    <LegalDocumentPage
      docType="PRIVACY"
      fallbackLastUpdated={PRIVACY_POLICY_LAST_UPDATED}
      fallbackTitle="Privacy Policy"
      fallback={<PrivacyTemplateFallback />}
    />
  );
}

function PrivacyTemplateFallback() {
  return (
    <>
      <h2>1. Who we are</h2>
      <p>
        <code>[ORGANISATION NAME]</code> (&quot;we&quot;, &quot;us&quot;)
        operates this conference platform and related Events. This Privacy
        Policy explains what personal data we collect, why we process it, who we
        share it with, how long we keep it, and the rights available to you.
      </p>
      <p>
        Privacy contact: <code>[CONTACT EMAIL]</code>
        <br />
        Postal / registered address: <code>[POSTAL ADDRESS]</code>
        <br />
        If we appoint a Data Protection Officer or EU/UK representative, their
        details will appear here: <code>[DPO OR REPRESENTATIVE DETAILS]</code>.
      </p>

      <h2>2. Scope</h2>
      <p>
        This policy covers personal data processed when you browse our public
        sites, create an account, register for an Event, purchase tickets,
        submit a CFP or scholarship application, volunteer, sponsor, speak,
        message other participants, or contact us. Event-specific notices may
        supplement this policy where an organiser publishes additional terms.
      </p>

      <h2>3. What we collect at registration and related flows</h2>
      <p>Depending on the form and Event, we may collect:</p>
      <ul>
        <li>
          <strong>Identity and contact:</strong> name, email, phone, company,
          job title, country/region, dietary or accessibility notes you choose
          to provide
        </li>
        <li>
          <strong>Account data:</strong> authentication identifiers from our
          identity provider, profile preferences, and communication settings
        </li>
        <li>
          <strong>Transaction data:</strong> ticket type, order references,
          payment status, billing country, and limited payment metadata from our
          payment processor (we do not store full card numbers on our servers)
        </li>
        <li>
          <strong>Programme participation:</strong> sessions you save, CFP
          proposals, speaker bios, volunteer shifts, scholarship applications
        </li>
        <li>
          <strong>Onsite and virtual attendance:</strong> check-in status, badge
          data, virtual session join metadata where enabled
        </li>
        <li>
          <strong>Photography and recordings:</strong> images and audio/video
          captured at the Event when photography or recording is active
        </li>
        <li>
          <strong>Technical data:</strong> IP address, device/browser type,
          approximate location derived from IP, pages viewed, referrer, and
          cookie or similar identifiers (see our{' '}
          <a href="/cookies">Cookie Policy</a>)
        </li>
        <li>
          <strong>Communications:</strong> messages you send to us or through
          platform messaging tools, and support tickets
        </li>
      </ul>
      <p>
        We do not require special-category data to register. If you voluntarily
        share health, accessibility, or similar details so we can support you at
        the Event, we process that information only for that purpose and with
        appropriate safeguards.
      </p>

      <p>
        The first-party page-view tracker is optional. Before acceptance it
        records nothing, including aggregate page counts. After acceptance it
        stores a pseudonymous browser ID, page paths, external referrers, user
        agents, campaign fields, advertising click IDs, and keywords. If consent
        is still granted at registration, visitor and campaign attribution,
        including click IDs from the same event, can be joined to the registration.
        Referral cookies and referral click counting also require consent. Acceptance after an absent or declined choice
        starts a fresh visitor ID and discards old campaign and referral
        cookies; registration ignores stored attribution until that reset completes.
        When your browser saves your declined choice, tracking and new registration
        attribution stop on the next request; it does not erase previously collected records. Use Cookie
        preferences in the public footer to change your choice, and see the
        Cookie Policy for cookie durations and removal.
      </p>

      <h2>4. Why we process data and lawful bases</h2>
      <p>
        Operators in <code>[JURISDICTION]</code> should map each purpose to a
        valid lawful basis (for example GDPR Art. 6). Typical mappings for an
        events platform include:
      </p>
      <ul>
        <li>
          <strong>Contract:</strong> creating your account, processing
          registration and payment, delivering the Event, sending transactional
          emails (confirmation, schedule changes, venue updates)
        </li>
        <li>
          <strong>Legitimate interests:</strong> securing the platform,
          preventing fraud, understanding aggregate attendance, improving the
          product, limited direct marketing where permitted and subject to your
          opt-out rights
        </li>
        <li>
          <strong>Consent:</strong> non-essential cookies/analytics; marketing
          newsletters you opt into; sharing attendee details with sponsors (see
          below); optional directory visibility
        </li>
        <li>
          <strong>Legal obligation:</strong> tax, accounting, and responding to
          lawful requests from authorities
        </li>
      </ul>
      <p>
        Where we rely on legitimate interests, you may object as described in
        Section 8. Where we rely on consent, you may withdraw it at any time
        without affecting processing already carried out.
      </p>

      <h2>5. Sharing with sponsors — only on explicit consent</h2>
      <p>
        We do <strong>not</strong> sell your registration data. We share
        individual attendee contact details with Event sponsors only when you
        give <strong>explicit, informed consent</strong> for that purpose (for
        example, by opting in on the registration form or a separate consent
        control). Consent should name the categories of recipients or specific
        sponsors where practical, and you can refuse without losing access to
        core ticket features unless a particular benefit is clearly conditioned
        on that consent and lawful.
      </p>
      <p>
        Aggregate, de-identified statistics (for example, attendee counts by
        industry) may be shared with sponsors without identifying you.
      </p>

      <h2>6. Other recipients</h2>
      <p>We may share personal data with:</p>
      <ul>
        <li>
          Service providers who process data on our instructions (hosting,
          email, payments, authentication, analytics, customer support)
        </li>
        <li>
          Venue, security, or catering partners when needed to run the Event
          safely
        </li>
        <li>
          Professional advisers and insurers under confidentiality obligations
        </li>
        <li>
          Authorities when required by law or to protect rights, safety, or
          property
        </li>
        <li>
          A successor organisation in a merger, acquisition, or asset transfer,
          with notice where required
        </li>
      </ul>
      <p>
        List primary processors here for operator transparency:{' '}
        <code>[LIST OF KEY PROCESSORS]</code>.
      </p>

      <h2>7. International transfers</h2>
      <p>
        If you are in the EEA, UK, or another region with transfer restrictions,
        data may be processed in countries outside your region (including where
        our hosting or tooling providers operate). We use appropriate safeguards
        such as standard contractual clauses or equivalent mechanisms where
        required. Details: <code>[TRANSFER SAFEGUARDS SUMMARY]</code>.
      </p>

      <h2>8. Retention</h2>
      <p>
        We keep personal data only as long as needed for the purposes above, then
        delete or irreversibly anonymize it, unless a longer period is required
        by law. Template retention targets for operators to confirm:
      </p>
      <ul>
        <li>
          Registration and ticket records: <code>[RETENTION — REGISTRATIONS]</code>{' '}
          (for example, duration of Event plus accounting period)
        </li>
        <li>
          Marketing contacts who have not engaged: until unsubscribe or{' '}
          <code>[RETENTION — MARKETING]</code>
        </li>
        <li>
          Security logs: <code>[RETENTION — LOGS]</code>
        </li>
        <li>
          Photos and recordings: <code>[RETENTION — MEDIA]</code>, or until a
          valid erasure request is fulfilled where applicable
        </li>
      </ul>

      <h2>9. Your rights</h2>
      <p>
        Subject to applicable law (including GDPR/UK GDPR and similar regimes),
        you may have the right to:
      </p>
      <ul>
        <li>
          <strong>Access</strong> the personal data we hold about you
        </li>
        <li>
          <strong>Export / portability</strong> — receive a copy in a structured,
          commonly used, machine-readable format where that right applies
        </li>
        <li>
          <strong>Rectification</strong> of inaccurate or incomplete data
        </li>
        <li>
          <strong>Erasure</strong> (&quot;right to be forgotten&quot;) in the
          circumstances set out by law
        </li>
        <li>
          <strong>Restriction</strong> of processing in certain cases
        </li>
        <li>
          <strong>Objection</strong> to processing based on legitimate interests
          or to direct marketing
        </li>
        <li>
          <strong>Withdraw consent</strong> where processing is consent-based
        </li>
      </ul>
      <p>
        To exercise these rights, email <code>[CONTACT EMAIL]</code> with enough
        detail for us to verify your identity and locate your records. We will
        respond within the period required by law (for example, one month under
        GDPR, extendable where permitted). You may also lodge a complaint with
        your supervisory authority: <code>[SUPERVISORY AUTHORITY]</code>.
      </p>

      <h2>10. Children</h2>
      <p>
        Our Events and platform are directed at professionals and are not
        intended for children under <code>[MINIMUM AGE]</code>. We do not
        knowingly collect personal data from children below that age. If you
        believe we have, contact us so we can delete it.
      </p>

      <h2>11. Security</h2>
      <p>
        We implement technical and organisational measures appropriate to the
        risk, including access controls, encryption in transit, and least-privilege
        operational practices. No method of transmission or storage is
        completely secure; please use strong unique passwords and protect your
        devices.
      </p>

      <h2>12. Cookies and similar technologies</h2>
      <p>
        See our separate <a href="/cookies">Cookie Policy</a> for essential vs
        analytics cookies and how to change preferences.
      </p>

      <h2>13. Changes</h2>
      <p>
        We may update this Privacy Policy from time to time. The &quot;Last
        updated&quot; date will change when we do. Material changes will be
        called out on this page or by email when appropriate.
      </p>

      <h2>14. Contact</h2>
      <p>
        Privacy requests and questions: <code>[CONTACT EMAIL]</code>.
      </p>
    </>
  );
}
