/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import { LegalDocumentPage } from '../_components/legal-document-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Refunds & Transfers — ConferenceOS',
  description:
    'Template refunds and transfers policy covering refund windows, name changes, transfers, cancellations, and postponements. Review with counsel before launch.',
};

export default function RefundsAndTransfersPage() {
  return (
    <LegalDocumentPage
      docType="REFUNDS"
      fallbackTitle="Refunds & Transfers"
      fallback={<RefundsTemplateFallback />}
    />
  );
}

function RefundsTemplateFallback() {
  return (
    <>
      <h2>1. Overview</h2>
      <p>
        This policy explains how <code>[ORGANISATION NAME]</code> handles
        refunds, ticket transfers, and name changes for paid Event
        registrations processed through this platform. It forms part of our{' '}
        <a href="/terms">Terms of Service</a>. Consumer cooling-off rights and
        mandatory refund rules may apply in <code>[JURISDICTION]</code> — have
        counsel adapt this template before launch.
      </p>
      <p>
        Support contact: <code>[CONTACT EMAIL]</code>
      </p>

      <h2>2. Refund window</h2>
      <p>
        Unless a specific Event page states otherwise, you may request a refund
        of the ticket purchase price within <code>[REFUND WINDOW]</code> of the
        original purchase date, provided the request is received no later than{' '}
        <code>[REFUND CUTOFF BEFORE EVENT]</code> before the Event start date.
      </p>
      <ul>
        <li>
          Refund requests must come from the purchaser or registered attendee
          email associated with the order.
        </li>
        <li>
          Approved refunds are returned to the original payment method when the
          payment provider allows it. Processing time after approval:{' '}
          <code>[REFUND PROCESSING TIME]</code>.
        </li>
        <li>
          Payment-processor fees, currency conversion differences, or bank
          charges that we cannot recover may be non-refundable if disclosed at
          purchase: <code>[FEE REFUND RULES]</code>.
        </li>
        <li>
          Free, complimentary, scholarship, and sponsor-comped registrations are
          not eligible for cash refunds.
        </li>
        <li>
          After the refund window or cutoff, tickets are non-refundable except
          where this policy provides a remedy for Event cancellation/postponement
          or where mandatory law requires otherwise.
        </li>
      </ul>

      <h2>3. How to request a refund</h2>
      <ol>
        <li>
          Email <code>[CONTACT EMAIL]</code> with subject &quot;Refund
          request&quot;.
        </li>
        <li>
          Include order or registration reference, Event name, purchaser email,
          and reason for the request.
        </li>
        <li>
          We will confirm eligibility under this policy and notify you of the
          outcome.
        </li>
      </ol>

      <h2>4. Transfer to another person</h2>
      <p>
        If you cannot attend, you may transfer your registration to another
        person who meets any Event eligibility rules, subject to the following:
      </p>
      <ul>
        <li>
          Transfer requests must be submitted by{' '}
          <code>[TRANSFER DEADLINE]</code> before the Event starts.
        </li>
        <li>
          Provide the new attendee&apos;s full name, email, and any required
          registration fields (company, job title, dietary notes, etc.).
        </li>
        <li>
          The original registrant&apos;s access ends when the transfer is
          completed; the new registrant receives confirmation and becomes bound
          by the Terms, Code of Conduct, and Privacy Policy.
        </li>
        <li>
          Transfers may be refused if the ticket type is non-transferable by
          design (for example, certain scholarship or press passes), if the
          transfer would violate capacity or eligibility rules, or if fraud is
          suspected.
        </li>
        <li>
          Commercial resale above face value is not permitted without our prior
          written consent.
        </li>
      </ul>
      <p>
        Where the platform offers a self-service transfer link, use that flow
        first; otherwise email <code>[CONTACT EMAIL]</code>.
      </p>

      <h2>5. Name changes</h2>
      <p>
        Correcting a typo or updating a legal name on the same person&apos;s
        registration is a name change, not a transfer. Name changes requested by{' '}
        <code>[NAME CHANGE DEADLINE]</code> are completed at no charge when
        badge printing and access-control systems allow. Requests after badges
        are printed may incur a fee of <code>[NAME CHANGE FEE]</code> or may be
        limited to digital credential updates only.
      </p>
      <p>
        Changing the registration to a different individual is treated as a
        transfer under Section 4.
      </p>

      <h2>6. Ticket type changes and upgrades</h2>
      <p>
        Upgrades to a higher-priced ticket type are allowed when capacity
        remains, upon payment of the difference. Downgrades and switches to
        lower-priced types are handled as a refund of the difference only when
        still inside the refund window and when the original ticket type is not
        sold out in a way that prevents reuse. Group and discount inventory may
        have additional restrictions stated at purchase.
      </p>

      <h2>7. If we cancel the Event</h2>
      <p>
        If <code>[ORGANISATION NAME]</code> cancels an Event entirely and does
        not offer a postponed date, paid registrants will receive a full refund
        of the ticket purchase price (subject to the fee rules in Section 2).
        We are not responsible for travel, hotel, or other incidental costs
        unless required by law or expressly stated for that Event.
      </p>

      <h2>8. If we postpone the Event</h2>
      <p>
        If we postpone the Event to new dates:
      </p>
      <ul>
        <li>
          Your registration automatically carries to the new dates unless we
          offer an opt-out.
        </li>
        <li>
          If you cannot attend the new dates, you may request a refund or
          transfer within <code>[POSTPONEMENT OPT-OUT WINDOW]</code> of our
          postponement notice.
        </li>
        <li>
          If the new dates are more than <code>[POSTPONEMENT THRESHOLD]</code>{' '}
          after the original dates, or move outside the original metro area, we
          will offer a refund on request even if the standard refund window has
          closed.
        </li>
      </ul>

      <h2>9. Programme and venue changes</h2>
      <p>
        Changes to individual speakers, sessions, rooms, or minor schedule
        adjustments are not grounds for a refund. If we make a material change
        to the Event format (for example, converting a fully in-person Event to
        virtual-only), we will describe your options — which may include a
        refund or credit — in the notice of that change.
      </p>

      <h2>10. Force majeure</h2>
      <p>
        Events may be affected by circumstances beyond our reasonable control,
        including severe weather, public health orders, labour disputes, venue
        failure, or infrastructure outages. Remedies in those cases follow
        Sections 7–9 and mandatory law. We will communicate as promptly as
        practical through the email on your registration.
      </p>

      <h2>11. Chargebacks</h2>
      <p>
        Please contact us before initiating a payment chargeback so we can
        resolve the issue. Unresolved chargebacks may result in cancellation of
        the registration and denial of entry.
      </p>

      <h2>12. Contact</h2>
      <p>
        Refunds, transfers, and name-change requests: <code>[CONTACT EMAIL]</code>
        .
      </p>
    </>
  );
}
