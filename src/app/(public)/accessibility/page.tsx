/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import { LegalDocumentPage } from '../_components/legal-document-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Accessibility Statement — ConferenceOS',
  description:
    'Template accessibility statement covering WCAG 2.2 AA targets, venue access, captions, accommodations, and barrier reporting. Review with counsel before launch.',
};

export default function AccessibilityStatementPage() {
  return (
    <LegalDocumentPage
      docType="ACCESSIBILITY"
      fallbackTitle="Accessibility Statement"
      fallback={<AccessibilityTemplateFallback />}
    />
  );
}

function AccessibilityTemplateFallback() {
  return (
    <>
      <h2>1. Our commitment</h2>
      <p>
        <code>[ORGANISATION NAME]</code> aims to make our conference platform
        and Events usable by as many people as possible. This Accessibility
        Statement describes our digital and physical accessibility goals, how to
        request accommodations, and how to report barriers. It is an operational
        template — verify claims against your actual product and venues before
        publishing.
      </p>

      <h2>2. Digital accessibility target</h2>
      <p>
        We target conformance with the{' '}
        <strong>Web Content Accessibility Guidelines (WCAG) 2.2 Level AA</strong>{' '}
        for public pages of this platform, including registration, schedule,
        speaker, and policy surfaces. That means we design and test for
        perceivable, operable, understandable, and robust experiences, including:
      </p>
      <ul>
        <li>Keyboard access to interactive controls</li>
        <li>Visible focus states and skip links where appropriate</li>
        <li>Text alternatives for meaningful images</li>
        <li>Sufficient colour contrast for primary text and controls</li>
        <li>Resizable text without loss of essential content</li>
        <li>
          Form labels, error identification, and status messages that assistive
          technologies can announce
        </li>
        <li>
          Semantic structure (headings, landmarks, lists) for screen-reader
          navigation
        </li>
      </ul>
      <p>
        Known limitations and third-party embeds (maps, video players, payment
        widgets) may not fully meet WCAG 2.2 AA. We document significant known
        issues here as they are identified:{' '}
        <code>[KNOWN ACCESSIBILITY LIMITATIONS]</code>.
      </p>

      <h2>3. Compatibility and testing</h2>
      <p>
        We test with modern browsers and common assistive technologies as part of
        our release process. Primary environments we support:{' '}
        <code>[SUPPORTED BROWSERS / AT]</code>. Automated checks and manual
        review are both used; neither alone guarantees full conformance.
      </p>

      <h2>4. Venue and physical access</h2>
      <p>
        For in-person Events, we work with venues to provide accessible routes,
        seating, restrooms, and service-animal policies consistent with local
        law. Venue-specific details (entrances, elevators, parking, quiet rooms)
        are published on each Event&apos;s venue page when available, and may
        also be requested from <code>[CONTACT EMAIL]</code>.
      </p>
      <ul>
        <li>
          Primary venue accessibility summary:{' '}
          <code>[VENUE ACCESSIBILITY SUMMARY]</code>
        </li>
        <li>
          Accessible parking / drop-off: <code>[PARKING / DROPOFF INFO]</code>
        </li>
        <li>
          Mobility equipment or onsite assistance:{' '}
          <code>[ONSITE MOBILITY SUPPORT]</code>
        </li>
      </ul>
      <p>
        We cannot guarantee that every historic or third-party venue is fully
        barrier-free. When limitations exist, we will describe them honestly and
        work with you on alternatives.
      </p>

      <h2>5. Captions, transcripts, and recorded sessions</h2>
      <p>
        For live virtual or hybrid sessions, we aim to provide captions where the
        platform and production setup allow. For recorded sessions released to
        attendees or the public, we aim to provide captions and, where practical,
        transcripts or searchable text alternatives.
      </p>
      <ul>
        <li>
          Live captioning default for this Event series:{' '}
          <code>[LIVE CAPTIONING DEFAULT — YES/NO/PARTIAL]</code>
        </li>
        <li>
          Post-event recording access and caption timeline:{' '}
          <code>[RECORDING / CAPTION TIMELINE]</code>
        </li>
      </ul>
      <p>
        If you need a specific format (for example, advance materials, CART, or a
        sign-language interpreter), submit an accommodation request as early as
        possible using the process below.
      </p>

      <h2>6. How to request an accommodation</h2>
      <p>
        We encourage requests as soon as you register, and no later than{' '}
        <code>[ACCOMMODATION REQUEST DEADLINE]</code> before the Event start
        date when possible. Late requests will still be considered; some services
        may take longer to arrange.
      </p>
      <ol>
        <li>
          Email <code>[CONTACT EMAIL]</code> with the subject line
          &quot;Accessibility accommodation&quot;.
        </li>
        <li>
          Include your name, registration email, Event name, and a description of
          the accommodation you need (you do not need to share a diagnosis).
        </li>
        <li>
          Tell us any timing constraints (for example, which days or sessions
          matter most).
        </li>
      </ol>
      <p>
        We will acknowledge receipt and work with you on a reasonable
        accommodation. Examples we commonly support when feasible: reserved
        seating, dietary needs tied to medical requirements, materials in
        alternate formats, quiet-room information, and assistance locating
        accessible routes.
      </p>

      <h2>7. How to report a barrier</h2>
      <p>
        If you encounter an accessibility barrier on this website or at an Event,
        please tell us:
      </p>
      <ul>
        <li>
          Email: <code>[CONTACT EMAIL]</code>
        </li>
        <li>
          Include the page URL or Event location, what you were trying to do,
          what went wrong, and your browser or assistive technology if relevant
        </li>
      </ul>
      <p>
        We aim to respond within <code>[RESPONSE TIMEFRAME]</code> and will
        prioritize barriers that block registration, essential Event information,
        or safe physical access.
      </p>

      <h2>8. Feedback and continuous improvement</h2>
      <p>
        Accessibility is ongoing. We welcome feedback from attendees, speakers,
        and sponsors, and we track remediation of high-impact issues in our
        product and operations backlog.
      </p>

      <h2>9. Formal complaints</h2>
      <p>
        If you are not satisfied with our response, you may escalate to{' '}
        <code>[ESCALATION CONTACT]</code>. Depending on your location, you may
        also have rights under disability or equality law, including the ability
        to contact a regulatory body: <code>[RELEVANT REGULATOR OR ADR]</code>.
      </p>

      <h2>10. Preparation date</h2>
      <p>
        This statement template was last prepared on the date shown at the top of
        this page. Operators should re-verify venue and product claims before
        each major Event.
      </p>
    </>
  );
}
