/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Where a confirmed free registration lands next. Client-safe: no server
 * imports, so the register form and the karma step page share one builder.
 */

export function confirmationPathForToken(
  eventSlug: string,
  token: string
): string {
  return `/events/${eventSlug}/confirmation?token=${encodeURIComponent(token)}`;
}

export type PostRegistrationPathInput = {
  eventSlug: string;
  confirmationToken: string | null;
  registrationId: string | null;
  /**
   * Server verdict from `createRegistration`: true only when the registrant
   * resolved to an account. `undefined` (verdict missing) keeps the karma
   * route, which re-checks identity and skips itself when it does not apply.
   */
  offerKarmaStep?: boolean;
};

/**
 * The karma step (#1066) is account-scoped — score, activities, and the
 * Meetup link all need a signed-in user — and its page redirects anonymous
 * visitors to confirmation. Sending an anonymous registrant through it costs
 * a whole extra App Router navigation (RSC fetch, commit, client redirect)
 * before confirmation renders, so go straight to confirmation instead.
 */
export function postRegistrationPath({
  eventSlug,
  confirmationToken,
  registrationId,
  offerKarmaStep,
}: PostRegistrationPathInput): string {
  if (offerKarmaStep === false && confirmationToken) {
    return confirmationPathForToken(eventSlug, confirmationToken);
  }
  // No token means only the server can sign a confirmation URL; the karma
  // page does that (buildConfirmationUrl) when it skips itself.
  const karmaQs = new URLSearchParams();
  if (confirmationToken) karmaQs.set('token', confirmationToken);
  else if (registrationId) karmaQs.set('registrationId', registrationId);
  const qs = karmaQs.toString();
  return `/events/${eventSlug}/register/karma${qs ? `?${qs}` : ''}`;
}
