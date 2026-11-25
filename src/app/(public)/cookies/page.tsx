/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Metadata } from 'next';
import { LegalDocumentPage } from '../_components/legal-document-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Cookie Policy — ConferenceOS',
  description:
    'Template cookie policy explaining essential and analytics cookies, preference controls, and what analytics measure. Review with counsel before launch.',
};

export default function CookiePolicyPage() {
  return (
    <LegalDocumentPage
      docType="COOKIE"
      fallbackTitle="Cookie Policy"
      fallback={<CookieTemplateFallback />}
    />
  );
}

function CookieTemplateFallback() {
  return (
    <>
      <h2>1. Overview</h2>
      <p>
        This Cookie Policy explains how <code>[ORGANISATION NAME]</code> uses
        cookies and similar technologies on this conference platform. It should
        be read with our <a href="/privacy">Privacy Policy</a>. Cookie consent
        rules vary by jurisdiction; configure your banner and defaults to match{' '}
        <code>[JURISDICTION]</code> requirements before launch.
      </p>

      <h2>2. What cookies are</h2>
      <p>
        Cookies are small text files stored on your device when you visit a site.
        Similar technologies include local storage, session storage, pixels, and
        software development kits that store or read identifiers. We use
        &quot;cookies&quot; here to cover these technologies for simplicity.
      </p>

      <h2>3. How we categorize cookies</h2>

      <h3>Essential cookies</h3>
      <p>
        These cookies are necessary for the platform to function. They enable
        security, authentication, load balancing, fraud prevention, ticket
        checkout integrity, and remembering choices that are strictly necessary
        (for example, that you dismissed a required system notice). The site
        cannot operate correctly without them, so they are set without optional
        consent where the law allows.
      </p>
      <p>Examples of essential purposes on an events platform:</p>
      <ul>
        <li>Keeping you signed in during a session</li>
        <li>Protecting forms and APIs against cross-site request forgery</li>
        <li>Maintaining shopping-cart or multi-step registration state</li>
        <li>
          Remembering a cookie-preference decision in this browser&apos;s local
          storage (not a cookie sent to the server) so we do not re-prompt every
          page load when optional analytics are enabled
        </li>
        <li>
          Recording referral or attribution codes required to complete a
          registration flow you initiated
        </li>
      </ul>

      <h3>Analytics cookies</h3>
      <p>
        Analytics cookies help us understand how the platform is used so we can
        improve content, navigation, and Event operations. They are not used to
        show third-party advertising on other sites under this template unless
        you add that capability and update this policy.
      </p>
      <p>
        Where required, analytics cookies are set only after you opt in (or after
        another valid lawful basis your counsel approves). You can change your
        choice at any time (see Section 5).
      </p>

      <h2>4. What our analytics actually measure</h2>
      <p>
        When analytics are enabled, we typically measure aggregate product and
        marketing performance, such as:
      </p>
      <ul>
        <li>Page views, referrers, and navigation paths through the site</li>
        <li>
          Which Event pages, speaker profiles, and schedule views are most used
        </li>
        <li>
          Funnel steps for registration (for example, view ticket → start
          checkout → complete registration), without storing full payment card
          data in analytics tools
        </li>
        <li>
          Device category, browser family, and approximate geographic region
          (city/country level, not precise GPS)
        </li>
        <li>
          Campaign performance for links that include UTM parameters (source,
          medium, campaign)
        </li>
        <li>
          Error rates and performance signals that help us fix broken pages
        </li>
      </ul>
      <p>
        Analytics tools may assign a pseudonymous identifier to your browser so
        visits can be counted as part of a session. We configure tools to avoid
        collecting unnecessary free-text fields that might contain personal
        data. Tool name(s) used in production:{' '}
        <code>[ANALYTICS PROVIDER(S)]</code>.
      </p>

      <h2>5. How to change your preferences</h2>
      <p>You can control non-essential cookies in several ways:</p>
      <ul>
        <li>
          <strong>On-site preference centre:</strong> the Cookie preferences
          control in the site footer, shown when this install has enabled
          optional analytics. Open it to allow or refuse those cookies. The
          choice is stored in this browser. If storage is blocked, it lasts
          for the current page view only.
        </li>
        <li>
          <strong>Browser settings:</strong> most browsers let you block or
          delete cookies. Blocking all cookies may break sign-in, registration,
          or checkout.
        </li>
        <li>
          <strong>Global Privacy Control / similar signals:</strong> if we
          honour browser-level opt-out signals in your region, we will document
          that behaviour here: <code>[GPC / SIGNAL HANDLING]</code>.
        </li>
      </ul>
      <p>
        Withdrawing analytics consent does not affect essential cookies needed to
        run the site. Choosing decline after you had accepted reloads the page
        so the optional tags are left out of the next document. That reload
        does not delete cookies those tags already set, and it does not erase
        historical analytics events already collected in aggregate form.
      </p>

      <h2>6. Cookie duration</h2>
      <ul>
        <li>
          <strong>Session cookies</strong> expire when you close the browser (or
          after a short idle period).
        </li>
        <li>
          <strong>Persistent cookies</strong> remain until they expire or you
          delete them. Preference and analytics identifiers typically last from
          days to months: <code>[ANALYTICS COOKIE MAX AGE]</code>.
        </li>
      </ul>

      <h2>7. Third parties</h2>
      <p>
        Some cookies are set by third parties that provide authentication,
        payments, video, or analytics. Those parties may process data under their
        own policies. Primary third parties: <code>[LIST KEY VENDORS]</code>.
      </p>

      <h2>8. Updates</h2>
      <p>
        We may update this Cookie Policy when our technologies or legal
        requirements change. Check the &quot;Last updated&quot; date at the top
        of this page.
      </p>

      <h2>9. Contact</h2>
      <p>
        Questions about cookies or this policy: <code>[CONTACT EMAIL]</code>.
      </p>
    </>
  );
}
