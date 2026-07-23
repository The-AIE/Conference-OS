/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Scholarship confirm page must only show success when the visitor has real
 * submission context (application id from the post-submit redirect). Bare
 * visits must not render a false "Application Submitted!" state.
 */

export type ScholarshipConfirmState =
  | { kind: 'success'; applicationId: string; eventSlug: string }
  | { kind: 'no-application'; eventSlug: string };

export function resolveScholarshipConfirmState(input: {
  eventSlug: string | null | undefined;
  applicationId: string | null | undefined;
}): ScholarshipConfirmState {
  const eventSlug =
    typeof input.eventSlug === 'string' && input.eventSlug.trim().length > 0
      ? input.eventSlug.trim()
      : '';
  const applicationId =
    typeof input.applicationId === 'string' &&
    input.applicationId.trim().length > 0
      ? input.applicationId.trim()
      : '';

  // Missing slug should never produce /events/undefined links.
  const safeSlug = eventSlug && eventSlug !== 'undefined' ? eventSlug : '';

  if (!safeSlug || !applicationId || applicationId === 'undefined') {
    return { kind: 'no-application', eventSlug: safeSlug };
  }

  return { kind: 'success', applicationId, eventSlug: safeSlug };
}

export function scholarshipEventHref(eventSlug: string, path = ''): string {
  if (!eventSlug) return '/';
  const suffix = path.startsWith('/') ? path : path ? `/${path}` : '';
  return `/events/${eventSlug}${suffix}`;
}
