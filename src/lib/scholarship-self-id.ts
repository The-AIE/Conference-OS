/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Optional scholarship self-identification + employment fields (#27).
 *
 * Stored as free strings on ScholarshipApplication. Never required; never
 * gate eligibility. Explicit "prefer not to say" is distinct from blank
 * (skipped). Reviewer/organizer detail + aggregate counts only — not public.
 */

export const PREFER_NOT_TO_SAY = 'prefer_not_to_say';

export type SelectOption = { value: string; label: string };

export const SELF_ID_GENDER_OPTIONS: SelectOption[] = [
  { value: 'woman', label: 'Woman' },
  { value: 'man', label: 'Man' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'self_describe', label: 'Prefer to self-describe' },
  { value: PREFER_NOT_TO_SAY, label: 'Prefer not to say' },
];

export const SELF_ID_RACE_ETHNICITY_OPTIONS: SelectOption[] = [
  { value: 'asian', label: 'Asian' },
  { value: 'black_african_american', label: 'Black or African American' },
  { value: 'hispanic_latino', label: 'Hispanic or Latino' },
  { value: 'indigenous', label: 'Indigenous / Native' },
  { value: 'middle_eastern_north_african', label: 'Middle Eastern or North African' },
  { value: 'white', label: 'White' },
  { value: 'multiracial', label: 'Multiracial / Multiethnic' },
  { value: 'self_describe', label: 'Prefer to self-describe' },
  { value: PREFER_NOT_TO_SAY, label: 'Prefer not to say' },
];

export const SELF_ID_DISABILITY_OPTIONS: SelectOption[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: PREFER_NOT_TO_SAY, label: 'Prefer not to say' },
];

/** Matches schema comment: employed | unemployed | student | career-change | … */
export const EMPLOYMENT_STATUS_OPTIONS: SelectOption[] = [
  { value: 'employed', label: 'Employed' },
  { value: 'unemployed', label: 'Unemployed' },
  { value: 'student', label: 'Student' },
  { value: 'career-change', label: 'Career change' },
  { value: PREFER_NOT_TO_SAY, label: 'Prefer not to say' },
];

const OPTIONAL_REPORTING_NOTE =
  'Optional, for reporting only — does not affect your application.';

export const SELF_ID_FIELD_META = {
  selfIdGender: {
    name: 'selfIdGender' as const,
    label: 'Gender identity',
    note: OPTIONAL_REPORTING_NOTE,
    options: SELF_ID_GENDER_OPTIONS,
  },
  selfIdRaceEthnicity: {
    name: 'selfIdRaceEthnicity' as const,
    label: 'Race / ethnicity',
    note: OPTIONAL_REPORTING_NOTE,
    options: SELF_ID_RACE_ETHNICITY_OPTIONS,
  },
  selfIdDisability: {
    name: 'selfIdDisability' as const,
    label: 'Disability status',
    note: OPTIONAL_REPORTING_NOTE,
    options: SELF_ID_DISABILITY_OPTIONS,
  },
  employmentStatus: {
    name: 'employmentStatus' as const,
    label: 'Employment status',
    note: OPTIONAL_REPORTING_NOTE,
    options: EMPLOYMENT_STATUS_OPTIONS,
  },
} as const;

export type ScholarshipSelfIdFieldKey = keyof typeof SELF_ID_FIELD_META;

/** Empty / whitespace → null (skipped). Valid option values kept as-is. */
export function normalizeOptionalSelfIdValue(
  value: string | null | undefined
): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function labelForSelfIdValue(
  field: ScholarshipSelfIdFieldKey,
  value: string | null | undefined
): string {
  if (value == null || value.trim() === '') return '—';
  const opt = SELF_ID_FIELD_META[field].options.find((o) => o.value === value);
  return opt?.label ?? value;
}

export type SelfIdAggregateBucket = { value: string; label: string; count: number };

/**
 * Count non-null responses per discrete value (including prefer_not_to_say).
 * Null/blank responses are counted under "Not provided".
 */
export function aggregateSelfIdField(
  field: ScholarshipSelfIdFieldKey,
  values: Array<string | null | undefined>
): SelfIdAggregateBucket[] {
  const counts = new Map<string, number>();
  let notProvided = 0;

  for (const raw of values) {
    const v = normalizeOptionalSelfIdValue(raw);
    if (v == null) {
      notProvided += 1;
      continue;
    }
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }

  const buckets: SelfIdAggregateBucket[] = SELF_ID_FIELD_META[field].options
    .map((opt) => ({
      value: opt.value,
      label: opt.label,
      count: counts.get(opt.value) ?? 0,
    }))
    .filter((b) => b.count > 0);

  // Include any unexpected free-text values not in the option list.
  for (const [value, count] of counts) {
    if (!SELF_ID_FIELD_META[field].options.some((o) => o.value === value)) {
      buckets.push({ value, label: value, count });
    }
  }

  buckets.push({
    value: '__not_provided__',
    label: 'Not provided',
    count: notProvided,
  });

  return buckets;
}
