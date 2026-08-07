/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import { LegalDocumentPage } from '../_components/legal-document-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Code of Conduct — ConferenceOS',
  description:
    'Template code of conduct covering expected behaviour, unacceptable conduct, reporting, enforcement, and scope. Review with counsel before launch.',
};

export default function CodeOfConductPage() {
  return (
    <LegalDocumentPage
      docType="CODE_OF_CONDUCT"
      fallbackTitle="Code of Conduct"
      fallback={<CodeOfConductTemplateFallback />}
    />
  );
}

function CodeOfConductTemplateFallback() {
  return (
    <>
      <h2>1. Purpose</h2>
      <p>
        <code>[ORGANISATION NAME]</code> is committed to a conference community
        that is welcoming, professional, and free from harassment. This Code of
        Conduct sets expectations for everyone who participates in our Events and
        related spaces. It is a community standard and operational policy
        template — adapt enforcement procedures with counsel and trained staff
        before launch.
      </p>

      <h2>2. Scope</h2>
      <p>This Code applies to:</p>
      <ul>
        <li>
          <strong>Venue:</strong> conference halls, workshops, expo floors,
          hallways, socials, and official off-site Event activities
        </li>
        <li>
          <strong>Online:</strong> virtual sessions, chat, attendee messaging,
          CFP systems, and other platform features we operate for the Event
        </li>
        <li>
          <strong>Social and community channels:</strong> official social media
          spaces, community forums, and online groups we host or moderate in
          connection with the Event
        </li>
        <li>
          <strong>Related conduct:</strong> behaviour immediately before, during,
          and after the Event that is connected to participation (including
          when representing yourself as an attendee, speaker, sponsor, or
          volunteer)
        </li>
      </ul>
      <p>
        Everyone is covered: attendees, speakers, sponsors, exhibitors,
        volunteers, staff, contractors, media, and guests.
      </p>

      <h2>3. Expected behaviour</h2>
      <ul>
        <li>Treat others with respect, courtesy, and professional kindness</li>
        <li>
          Assume good intent when collaborating, and clarify before escalating
        </li>
        <li>
          Respect personal boundaries, pronouns, and accessibility needs
        </li>
        <li>
          Give credit for others&apos; work; do not pressure anyone to share
          confidential information
        </li>
        <li>
          Follow venue rules, staff instructions, and local law
        </li>
        <li>
          Speak up (or report privately) if you witness harmful behaviour
        </li>
        <li>
          Keep discussions constructive in sessions, chats, and social channels
        </li>
      </ul>

      <h2>4. Unacceptable behaviour</h2>
      <p>Unacceptable behaviour includes, but is not limited to:</p>
      <ul>
        <li>
          Harassment, intimidation, stalking, or sustained disruption of talks
          or events
        </li>
        <li>
          Discriminatory jokes, slurs, or exclusion based on race, ethnicity,
          national origin, religion, gender, gender identity or expression,
          sexual orientation, disability, age, physical appearance, body size,
          or other protected characteristics under applicable law
        </li>
        <li>
          Unwelcome sexual attention, sexualized language or imagery in
          professional spaces, or inappropriate physical contact
        </li>
        <li>
          Threats of violence, incitement of violence, or encouragement of
          self-harm
        </li>
        <li>
          Unwanted recording or photography of individuals who have asked not to
          be recorded, or of private conversations, in violation of Event rules
        </li>
        <li>
          Spam, phishing, social-engineering, or misuse of attendee contact
          channels for solicitation
        </li>
        <li>
          Deliberate misgendering, outing someone&apos;s private information, or
          doxxing
        </li>
        <li>
          Retaliation against anyone who reports a concern in good faith
        </li>
      </ul>

      <h2>5. Reporting channel</h2>
      <p>
        If you experience or witness a violation, report it as soon as you can
        through any of the following:
      </p>
      <ul>
        <li>
          Email: <code>[CONTACT EMAIL]</code> (monitored by Event staff; for
          sensitive reports use the dedicated address if provided:{' '}
          <code>[CONDUCT REPORT EMAIL]</code>)
        </li>
        <li>
          Onsite: speak with identifiable staff at registration or the help desk
          — ask for the duty manager or Code of Conduct response team
        </li>
        <li>
          Online: use the in-product report control where available, or message
          moderators in official channels
        </li>
      </ul>
      <p>
        Include what happened, when and where, who was involved, and any
        witnesses or screenshots if you have them. You may report anonymously
        where the channel allows, though anonymity can limit our ability to
        follow up. If you are in immediate danger, contact local emergency
        services first: <code>[LOCAL EMERGENCY NUMBER]</code>.
      </p>
      <p>
        We treat reports as confidential to the extent practical for a fair
        response. We will not retaliate against good-faith reporters.
      </p>

      <h2>6. Enforcement and consequences</h2>
      <p>
        Staff will review reports promptly, take interim safety measures when
        needed, and determine an appropriate response based on severity, intent,
        history, and available information. Consequences may include one or more
        of the following:
      </p>
      <ul>
        <li>Verbal or written warning</li>
        <li>Mediation or facilitated conversation (only if all parties agree)</li>
        <li>
          Removal from a session, channel, or venue area without refund where
          permitted by the ticket terms
        </li>
        <li>Suspension or ban from the Event platform or future Events</li>
        <li>
          Termination of sponsorship, speaking, or volunteer privileges
        </li>
        <li>
          Referral to venue security or law enforcement when criminal activity
          is alleged or safety requires it
        </li>
      </ul>
      <p>
        Decisions are made by authorised staff of <code>[ORGANISATION NAME]</code>
        . Appeals process (if offered): <code>[APPEALS PROCESS SUMMARY]</code>.
      </p>

      <h2>7. Sponsors, speakers, and exhibitors</h2>
      <p>
        Marketing materials, booths, demos, and talks must comply with this Code.
        Sexualized or demeaning imagery, discriminatory targeting, or pressure
        tactics that harass attendees are not allowed. Sponsor staff are
        responsible for the conduct of anyone working their booth.
      </p>

      <h2>8. Relationship to other policies</h2>
      <p>
        This Code works alongside our <a href="/terms">Terms of Service</a>,{' '}
        <a href="/privacy">Privacy Policy</a>, and Event-specific policies.
        Nothing here limits remedies available under law.
      </p>

      <h2>9. Contact</h2>
      <p>
        General questions about this Code: <code>[CONTACT EMAIL]</code>.
      </p>
    </>
  );
}
