/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public form validation + error-handling contract (#841).
 *
 * Pure helpers so every public submission surface can share the same
 * a11y/submit discipline without re-implementing string glue. Money/consent
 * migrations (registration, tickets) remain Tier-C follow-ups; this module
 * is the shared contract surface.
 */

/** Kind of failure to surface after a submit attempt. */
export type PublicFormErrorKind = 'validation' | 'server' | 'network';

export type PublicFormFieldState = {
  /** DOM id of the control (must match label htmlFor). */
  id: string;
  /** True when the current value fails client/server field rules. */
  invalid: boolean;
  /** Optional id of the element that describes the error. */
  errorId?: string;
  /** Optional id of help text that should stay linked when valid. */
  helpId?: string;
};

export type PublicFormSubmitState = {
  loading: boolean;
  /** Success lock (e.g. newsletter "You're in!") — also blocks re-submit. */
  submitted?: boolean;
};

/**
 * Inventory of public submission surfaces for #841 migration tracking.
 * Keep paths relative to repo root. `contractAdopted` flips as forms migrate.
 */
export type PublicFormInventoryEntry = {
  id: string;
  path: string;
  summary: string;
  /** Money/consent path — migrate via cos-review / Tier-C. */
  tierC: boolean;
  contractAdopted: boolean;
};

export const PUBLIC_FORM_INVENTORY: readonly PublicFormInventoryEntry[] = [
  {
    id: 'newsletter',
    path: 'src/components/newsletter-signup-form.tsx',
    summary: 'Email subscribe (homepage + event hero)',
    tierC: false,
    contractAdopted: true,
  },
  {
    id: 'contact',
    path: 'src/components/contact-form.tsx',
    summary: 'Public contact form (email + category → org.contactEmail)',
    tierC: false,
    contractAdopted: true,
  },
  {
    id: 'cfp',
    path: 'src/app/(public)/events/[eventSlug]/cfp/cfp-form.tsx',
    summary: 'CFP proposal submit',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'scholarship',
    path: 'src/app/(public)/events/[eventSlug]/scholarships/apply/scholarship-apply-form.tsx',
    summary: 'Scholarship application',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'volunteer',
    path: 'src/app/(public)/events/[eventSlug]/volunteers/volunteer-signup-client.tsx',
    summary: 'Volunteer signup',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'save-the-date',
    path: 'src/app/(public)/events/[eventSlug]/save-the-date/save-the-date-client.tsx',
    summary: 'Save-the-date capture',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'review',
    path: 'src/app/(public)/events/[eventSlug]/review/review-form.tsx',
    summary: 'Public event review submit',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'access',
    path: 'src/app/(public)/events/[eventSlug]/access/access-form.tsx',
    summary: 'Private event password gate',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'speak-interest',
    path: 'src/app/(public)/events/[eventSlug]/speak/speak-interest-client.tsx',
    summary: 'Speaker interest form',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'session-signup',
    path: 'src/app/(public)/events/[eventSlug]/schedule/session-signup-form.tsx',
    summary: 'Session capacity signup / waitlist',
    tierC: false,
    contractAdopted: false,
  },
  {
    id: 'registration',
    path: 'src/app/(public)/events/[eventSlug]/register/register-client.tsx',
    summary: 'Ticket registration / checkout',
    tierC: true,
    contractAdopted: false,
  },
  {
    id: 'group-registration',
    path: 'src/app/(public)/events/[eventSlug]/register/group/group-client.tsx',
    summary: 'Group registration',
    tierC: true,
    contractAdopted: false,
  },
  {
    id: 'contact-verify',
    path: 'src/app/(public)/events/[eventSlug]/confirmation/contact-verification.tsx',
    summary: 'Post-registration contact verify',
    tierC: true,
    contractAdopted: false,
  },
] as const;

/** Join aria-describedby tokens, dropping empties. */
export function joinDescribedBy(
  ...ids: Array<string | null | undefined | false>
): string | undefined {
  const parts = ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * aria-describedby for a field: error id when invalid, else optional help.
 * Pure — callers pass the ids they already mint for the surface.
 */
export function fieldDescribedBy(
  field: Pick<PublicFormFieldState, 'invalid' | 'errorId' | 'helpId'>,
): string | undefined {
  if (field.invalid && field.errorId) {
    return joinDescribedBy(field.errorId, field.helpId);
  }
  return joinDescribedBy(field.helpId);
}

/** aria-invalid only when true (omit attribute when valid). */
export function fieldAriaInvalid(invalid: boolean): true | undefined {
  return invalid ? true : undefined;
}

/** First invalid field id for focus management after failed submit. */
export function firstInvalidFieldId(
  fields: ReadonlyArray<Pick<PublicFormFieldState, 'id' | 'invalid'>>,
): string | null {
  for (const field of fields) {
    if (field.invalid && field.id) return field.id;
  }
  return null;
}

/**
 * Whether the submit control may fire. Blocks double-submit while loading
 * or after a success lock.
 */
export function canSubmitForm(state: PublicFormSubmitState): boolean {
  if (state.loading) return false;
  if (state.submitted) return false;
  return true;
}

/** Accessible submit label for the in-flight / success states. */
export function submitButtonAccessibleLabel(
  state: PublicFormSubmitState,
  labels: { idle: string; loading: string; submitted?: string },
): string {
  if (state.loading) return labels.loading;
  if (state.submitted && labels.submitted) return labels.submitted;
  return labels.idle;
}

/**
 * Classify a thrown/returned error for form-level messaging.
 * Validation stays field-local; server/network use the form summary alert.
 */
export function classifyPublicFormError(
  error: unknown,
  options?: { validationMessageIncludes?: RegExp },
): { kind: PublicFormErrorKind; message: string } {
  if (error instanceof TypeError && /fetch|network|Failed to fetch/i.test(String(error.message))) {
    return {
      kind: 'network',
      message: 'Network error. Check your connection and try again.',
    };
  }
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : 'Something went wrong. Please try again.';
  const re = options?.validationMessageIncludes;
  if (re && re.test(message)) {
    return { kind: 'validation', message };
  }
  return { kind: 'server', message };
}

/** Stable form-level alert element id for a surface prefix. */
export function formAlertId(idPrefix: string): string {
  return `${idPrefix}-form-error`;
}

/** Stable field error element id. */
export function fieldErrorId(idPrefix: string, fieldName: string): string {
  return `${idPrefix}-${fieldName}-error`;
}
