/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export interface TermsTemplateFallbackProps {
  /**
   * Organization.legalEntityName when set. Empty/null keeps the bracketed
   * `[ORGANISATION NAME]` placeholder so organizers see an explicit "not
   * filled in yet" signal before go-live.
   */
  legalEntityName?: string | null;
}

/**
 * Resolve the display form of the seller-of-record name in the in-repo terms
 * template. Exported for unit tests — pure string logic, no DB.
 */
export function resolveOrganisationNameDisplay(
  legalEntityName?: string | null
): { kind: 'value'; value: string } | { kind: 'placeholder' } {
  const trimmed = legalEntityName?.trim() ?? '';
  if (trimmed.length > 0) {
    return { kind: 'value', value: trimmed };
  }
  return { kind: 'placeholder' };
}

/** In-repo template only — never rendered when a published override exists. */
export function TermsTemplateFallback({
  legalEntityName,
}: TermsTemplateFallbackProps) {
  const orgName = resolveOrganisationNameDisplay(legalEntityName);
  const organisationNameNode =
    orgName.kind === 'value' ? (
      orgName.value
    ) : (
      <code>[ORGANISATION NAME]</code>
    );

  return (
    <>
      <h2>1. Agreement</h2>
      <p>
        These Terms of Service (&quot;Terms&quot;) govern your access to and use
        of websites, registration systems, and related services operated by{' '}
        {organisationNameNode} (&quot;we&quot;, &quot;us&quot;, or
        &quot;our&quot;) in connection with our events (each, an
        &quot;Event&quot;). By creating an account, registering for an Event,
        purchasing a ticket, or otherwise using our platform, you agree to these
        Terms. If you do not agree, do not use the services or purchase tickets.
      </p>
      <p>
        These Terms are a template. Governing law, liability caps, and consumer
        rights vary by jurisdiction. Replace placeholders and have counsel adapt
        this document for <code>[JURISDICTION]</code> before go-live.
      </p>

      <h2>2. Eligibility and accounts</h2>
      <p>
        You must provide accurate registration information and keep your contact
        details current. You are responsible for activity under your account and
        for safeguarding login credentials. We may suspend or terminate access
        if we reasonably believe you have violated these Terms, misused the
        platform, or created risk for other attendees or the Event.
      </p>

      <h2>3. Ticket purchase and registration</h2>
      <p>
        Ticket types, pricing, inclusions, capacity limits, and deadlines are
        described on the Event registration pages at the time of purchase.
        Completing checkout (or receiving a confirmed complimentary,
        scholarship, or sponsored registration) creates a registration for the
        named attendee only, unless a transfer is completed under our refunds
        and transfers policy.
      </p>
      <ul>
        <li>
          Payment is processed by our payment provider. You authorize us (and
          the provider) to charge the amount shown at checkout, including any
          disclosed taxes or fees.
        </li>
        <li>
          A confirmation email or in-product confirmation is evidence of
          registration status, subject to later cancellation, chargeback, or
          fraud review.
        </li>
        <li>
          Promotional codes, group rates, and early-bird pricing may be
          withdrawn or modified without affecting purchases already completed.
        </li>
        <li>
          You must not resell tickets for commercial gain except where we have
          expressly authorized resale or official transfer.
        </li>
      </ul>
      <p>
        Refunds, name changes, and transfers are governed by our{' '}
        <a href="/refunds">Refunds &amp; Transfers</a> policy, which forms part
        of these Terms for ticketed Events.
      </p>

      <h2>4. Event changes by the organiser</h2>
      <p>
        We aim to deliver the Event substantially as advertised, but conference
        programmes are dynamic. We may change speakers, sessions, venues within
        the same metro area, schedule, format (in-person, hybrid, or virtual),
        or ancillary activities when reasonably necessary. Material changes will
        be communicated through the contact details associated with your
        registration when practicable.
      </p>
      <p>
        If we cancel an Event entirely, or postpone it beyond a period set in
        the refunds policy, your remedies are limited to those described in the{' '}
        <a href="/refunds">Refunds &amp; Transfers</a> policy unless mandatory
        consumer law provides otherwise.
      </p>

      <h2>5. Cancellation by the organiser (individual registrations)</h2>
      <p>
        We may cancel a registration and refuse admission if: payment fails or is
        reversed; registration information is false or incomplete; you violate
        these Terms or our <a href="/code-of-conduct">Code of Conduct</a>; or we
        reasonably believe your attendance would create a safety, legal, or
        security risk. Where cancellation is due to your breach or fraud, we may
        withhold refunds to the extent permitted by law.
      </p>

      <h2>6. Force majeure</h2>
      <p>
        We are not liable for failure or delay in performing our obligations
        under these Terms (other than payment obligations already due) when the
        failure or delay results from causes beyond our reasonable control.
        Examples include natural disaster, epidemic or public-health emergency,
        government order or travel restriction, labor action, utility or network
        failure, venue unavailability, civil unrest, war, terrorism, or similar
        events. This section addresses organiser-
        <em>uncontrollable</em> causes; organiser-
        <em>initiated</em> programme changes are covered by section 4, and
        cancellation remedies remain as described in the{' '}
        <a href="/refunds">Refunds &amp; Transfers</a> policy and mandatory law.
      </p>
      <p>
        Where a force-majeure event prevents or materially impairs an Event, we
        will take reasonable steps to communicate the impact and any available
        remedies. This clause does not excuse liability that cannot be limited
        under applicable law.
      </p>
      <p>
        Force-majeure recognition, notice requirements, and available remedies
        vary by jurisdiction. Have counsel adapt this section for{' '}
        <code>[JURISDICTION]</code> before go-live — it is a template, not
        jurisdiction-neutral boilerplate.
      </p>

      <h2>7. Assumption of risk</h2>
      <p>
        Attendance at an in-person (or hybrid) Event involves inherent risks that
        cannot be eliminated entirely. These may include, without limitation,
        risks associated with crowds and public venues, travel to and from the
        venue, physical activity or movement around the site if applicable,
        exposure to illness, and interactions with other attendees. By
        registering for or attending an Event, you acknowledge these risks and
        voluntarily assume them to the fullest extent permitted by law.
      </p>
      <p>
        Nothing in this section limits liability that cannot be limited under
        applicable law (including for death or personal injury caused by
        negligence where such limitation is prohibited), or your rights under
        our <a href="/code-of-conduct">Code of Conduct</a> and accessibility
        commitments. Organisers should have counsel adapt this language for{' '}
        <code>[JURISDICTION]</code> and the specific Event format.
      </p>

      <h2>8. Acceptable use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>
          Disrupt the Event, platform, networks, or other attendees&apos;
          experience
        </li>
        <li>
          Harass, threaten, or discriminate against anyone, or encourage others
          to do so
        </li>
        <li>
          Scrape, crawl, or bulk-export platform data without our written
          permission
        </li>
        <li>
          Probe, scan, or attack the platform; attempt to bypass access controls;
          or introduce malware
        </li>
        <li>
          Use registration data, attendee directories, or messaging tools for
          spam, unsolicited marketing, or unauthorized solicitation
        </li>
        <li>
          Impersonate another person or misrepresent your affiliation with any
          organisation
        </li>
        <li>
          Record private sessions, capture credentials, or share access tokens
          in violation of Event rules
        </li>
      </ul>
      <p>
        We may investigate suspected misuse and cooperate with law enforcement
        when required or appropriate.
      </p>

      <h2>9. Photography, audio, and video</h2>
      <p>
        Events are typically photographed and may be recorded for documentation,
        marketing, sponsor reporting, and archival purposes. By attending an
        in-person or streamed Event, you acknowledge that your image, voice, or
        likeness may appear in such materials, subject to any photo or recording
        policy we publish for that Event and applicable law. If you need an
        accommodation regarding photography or recording, contact{' '}
        <code>[CONTACT EMAIL]</code> before the Event.
      </p>

      <h2>10. Intellectual property</h2>
      <p>
        Platform software, branding, and Event materials we publish remain our
        property or that of our licensors. Speakers and sponsors retain rights
        in their own content unless otherwise agreed. You may not copy,
        redistribute, or commercially exploit Event content except as we
        expressly permit (for example, personal use of materials shared with
        attendees after the Event).
      </p>

      <h2>11. Third-party services</h2>
      <p>
        Registration, payments, authentication, analytics, streaming, and
        communications may rely on third-party providers. Those providers have
        their own terms. We are not responsible for third-party services we do
        not control, except to the extent required by law.
      </p>

      <h2>12. Disclaimers</h2>
      <p>
        To the fullest extent permitted by law, the platform and Events are
        provided on an &quot;as is&quot; and &quot;as available&quot; basis. We
        do not warrant uninterrupted or error-free service, or that every
        session, speaker, or networking outcome will meet your expectations.
        Nothing in these Terms excludes liability that cannot be excluded under
        applicable law.
      </p>

      <h2>13. Limitation of liability</h2>
      <p>
        To the fullest extent permitted by law, {organisationNameNode}
        , its officers, employees, agents, and affiliates will not be liable for
        indirect, incidental, special, consequential, or punitive damages, or
        for lost profits, lost data, or business interruption, arising out of or
        related to the platform or an Event.
      </p>
      <p>
        Where liability cannot be excluded, our aggregate liability arising out
        of or related to these Terms or an Event is limited to the greater of
        (a) the amount you paid us for the specific ticket or registration
        giving rise to the claim, or (b) <code>[LIABILITY CAP AMOUNT]</code>,
        except where mandatory law requires a different standard (including for
        death or personal injury caused by negligence, fraud, or willful
        misconduct).
      </p>

      <h2>14. Indemnity</h2>
      <p>
        You will defend and indemnify {organisationNameNode} against
        claims, damages, and expenses (including reasonable legal fees) arising
        from your breach of these Terms, your misuse of the platform, or your
        unlawful conduct at an Event, to the extent permitted by law.
      </p>

      <h2>15. Changes to these Terms</h2>
      <p>
        We may update these Terms from time to time. The &quot;Last
        updated&quot; date will change when we do. Material changes will be
        highlighted on this page or communicated through reasonable channels.
        Continued use of the platform or attendance after the effective date
        constitutes acceptance of the updated Terms, except where local law
        requires a different consent mechanism.
      </p>

      <h2>16. Dispute resolution; arbitration and class-action waiver</h2>
      <p>
        <strong>Template only — not a drop-in enforceable clause.</strong>{' '}
        Binding arbitration and class-action waivers have real,
        jurisdiction-specific enforceability limits. Some jurisdictions restrict
        or prohibit consumer arbitration clauses, pre-dispute waivers of class
        or collective proceedings, or certain venue selections. Have counsel
        adapt this section for <code>[JURISDICTION]</code> before go-live; do
        not present this language as final legal advice or as automatically
        enforceable against every attendee.
      </p>
      <p>
        Subject to mandatory law and the counsel review above, any dispute
        arising out of or relating to these Terms or an Event shall be resolved
        by binding individual arbitration administered under the rules of{' '}
        <code>[ARBITRATION PROVIDER]</code> in <code>[ARBITRATION SEAT]</code>,
        rather than in court, except that either party may seek provisional
        relief in a court of competent jurisdiction to protect intellectual
        property or prevent imminent harm. You and we agree to arbitrate only in
        our individual capacities and not as a plaintiff or class member in any
        purported class, collective, consolidated, or representative proceeding,
        to the fullest extent permitted by law.
      </p>
      <p>
        If a court or arbitrator of competent jurisdiction finds the class-action
        waiver unenforceable as to a particular claim, that claim (and only that
        claim) may proceed in court subject to section 17, and the remainder of
        this section continues in effect to the extent permitted.
      </p>

      <h2>17. Governing law and contact</h2>
      <p>
        These Terms are governed by the laws of <code>[JURISDICTION]</code>,
        without regard to conflict-of-law principles that would require another
        jurisdiction&apos;s law, except where mandatory consumer protections in
        your place of residence apply. Courts in <code>[JURISDICTION]</code> will
        have exclusive jurisdiction, subject to those mandatory rights and to
        any binding arbitration process that counsel has adapted under section
        16.
      </p>
      <p>
        Questions about these Terms: <code>[CONTACT EMAIL]</code>.
      </p>
    </>
  );
}
