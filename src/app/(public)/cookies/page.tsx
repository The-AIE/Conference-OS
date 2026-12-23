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
          Remembering your choice in __Host-cos_consent for up to one year.
          It contains only granted or denied and is sent to this site on each
          request. Local storage also notifies other tabs; it does not authorize
          tracking. This Secure, host-only cookie is sent only to this host over HTTPS.
          Choices under the old marketing-consent name or in local storage are
          ignored; we ask you to choose again.
        </li>
        <li>
          Preventing reuse of old tracking history with __Host-cos_consent_reset.
          This Secure, host-only flag contains only 1, lasts up to one year, and is
          removed when the first accepted page view starts a fresh visitor ID.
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
        IDs and attaches no visitor, UTM, click-ID, or referral-cookie attribution
        to a registration. Referral cookies and click counting also require consent.
      </p>
      <p>
        After you accept, the first-party tracker records page paths, external
        referrers, user agents, UTM campaign fields, and supported advertising
        click IDs (gclid, gbraid, wbraid, fbclid, msclkid) and keywords. The cos_vid
        cookie identifies a browser pseudonymously for up to one year;
        cos_utm_first and cos_utm_last hold campaign attribution for up to 90 days.
        The cos_ref cookie holds an inbound referral code for up to 90 days;
        cos_ref_counted remembers a counted referral for up to 24 hours to reduce
        duplicate click counts. Consented referral codes can credit a registration.
        With consent still granted at registration, the visitor ID and campaign
        attribution can be linked to that registration, including click IDs from
        page views for the same event. Accepting from an undecided or declined state starts a fresh visitor
        ID and discards old UTM and referral cookies before using current landing
        parameters. Registration ignores stored attribution until this reset completes.
        These records are not anonymous aggregates.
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
        When your browser saves Decline after you accepted, this page reloads.
        Other open tabs reload when they receive the denial notification; if browser
        settings block both notification channels, reload those tabs yourself to
        stop already-loaded third-party scripts. On the next request without granted consent, the first-party
        tracking API records nothing and registration skips attribution.
        With a saved Decline, the next normal public page navigation or tracking API
        request expires existing cos_vid, cos_utm_first, cos_utm_last, cos_ref,
        and cos_ref_counted cookies.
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
          scripts may continue until the page reloads. Existing tracking cookies
          remain dormant until they expire, you decline, or you accept again and
          start fresh. Third-party cookie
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
