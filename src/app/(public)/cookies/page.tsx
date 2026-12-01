/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PRIVACY_POLICY_LAST_UPDATED } from '@/lib/privacy-policy-revision';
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
      fallbackLastUpdated={PRIVACY_POLICY_LAST_UPDATED}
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
          Remembering your choice in the marketing-consent cookie for up to one year.
          It contains only granted or denied and is sent to this site on each
          request. Local storage also notifies other tabs; it does not authorize
          tracking. A previous local-storage-only choice requires a new choice.
        </li>
        <li>
          Remembering an inbound referral code in cos_ref for up to 90 days.
          Referral-link counting and registration referral credit operate
          separately from optional page-view tracking.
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
        Optional analytics and marketing trackers stay off until you accept.
        You can change your choice at any time using Cookie preferences.
      </p>

      <h2>4. What our analytics actually measure</h2>
      <p>
        Before you accept, the first-party tracker records no page views, even
        aggregate counts, and sets no visitor or UTM cookies. It stores no click
        IDs and attaches no visitor, UTM, or click-ID attribution to a registration.
      </p>
      <p>
        After you accept, the first-party tracker records page paths, external
        referrers, user agents, UTM campaign fields, and supported advertising
        click IDs (gclid, gbraid, wbraid, fbclid, msclkid) and keywords. The cos_vid
        cookie identifies a browser pseudonymously for up to one year;
        cos_utm_first and cos_utm_last hold campaign attribution for up to 90 days.
        With consent still granted at registration, the visitor ID and campaign
        attribution can be linked to that registration, including click IDs from
        page views for the same event. These records are not anonymous aggregates.
      </p>
      <p>
        Configured third-party analytics and marketing tags also require consent.
        The operator must disclose the vendors and their collection practices:
        <code>[ANALYTICS PROVIDER(S)]</code>.
      </p>

      <h2>5. How to change your preferences</h2>
      <p>You can control non-essential cookies in several ways:</p>
      <ul>
        <li>
          <strong>On-site preference centre:</strong> the Cookie preferences
          control in the public site footer. Open it to allow or refuse optional
          tracking. If your browser cannot save the consent cookie, the previous
          saved choice, if any, still applies. Without a saved choice, Decline
          dismisses the prompt for the mounted page and tracking stays off; Accept
          leaves the prompt open. If a saved choice exists, a failed change leaves
          the prompt open on that choice.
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
        When your browser saves Decline after you accepted, the page reloads. On the next request without granted consent, the first-party
        tracking API records nothing and registration skips attribution.
        With a saved Decline, the next normal public page navigation or tracking API
        request expires existing cos_vid, cos_utm_first, and cos_utm_last cookies.
        Embedded schedules and some redirects defer this cleanup. Withdrawal does not erase
        historical page views or registration attribution, or delete cookies
        previously set by third-party tags. Essential cookies are unaffected.
      </p>

      <h2>6. Cookie duration</h2>
      <ul>
        <li>
          <strong>Session cookies</strong> expire when you close the browser (or
          after a short idle period).
        </li>
        <li>
          <strong>Persistent cookies</strong> remain until they expire or you
          delete them. The consent preference and first-party visitor cookie last up to one
          year; first-party UTM cookies last up to 90 days. Browsers may shorten
          these lifetimes. Safari can limit the script-written consent cookie to
          seven days. After expiry, the server stops recording page views and new
          registration attribution until you accept. We ask again on the next page
          load or when you open Cookie preferences. Already-loaded third-party
          scripts may continue until the page reloads. Existing visitor and UTM cookies
          remain dormant until they expire or you decline; accepting again can reuse
          them within their remaining lifetime. Third-party cookie
          durations: <code>[ANALYTICS COOKIE MAX AGE]</code>.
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
