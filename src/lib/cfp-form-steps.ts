/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { CfpSubmissionFormInput } from '@/lib/cfp-validation';

export type CfpStep = 1 | 2 | 3;

export type CfpFieldName = keyof CfpSubmissionFormInput;

/**
 * Which schema fields live on which step of the public CFP form. The form
 * validates a step's fields before advancing (#2115) and, on a failed submit,
 * jumps back to the first step that owns an error — so every registered field
 * must appear here exactly once.
 */
export const CFP_STEP_FIELDS: Record<CfpStep, readonly CfpFieldName[]> = {
  1: [
    'firstName',
    'lastName',
    'email',
    'bio',
    'organization',
    'jobTitle',
    'linkedinUrl',
    'xHandle',
    'websiteUrl',
    'youtubeUrl',
    'photoUrl',
  ],
  2: [
    'talkTitle',
    'talkAbstract',
    'talkFormat',
    'talkLevel',
    'trackPreference',
    'speakerNotes',
    'videoUrl',
    'slidesUrl',
  ],
  3: ['travelNeeds', 'travelDetails', 'avNeeds', 'shirtSize', 'recordingRelease'],
};

export const CFP_STEPS: readonly CfpStep[] = [1, 2, 3];

/** Step that owns a field, or null for an unknown key (e.g. a root-level issue). */
export function stepForField(field: string): CfpStep | null {
  for (const step of CFP_STEPS) {
    if ((CFP_STEP_FIELDS[step] as readonly string[]).includes(field)) return step;
  }
  return null;
}

/**
 * Lowest step that owns at least one of the given errored field names, or
 * null when none of them map to a step.
 */
export function firstStepWithErrors(erroredFields: Iterable<string>): CfpStep | null {
  let first: CfpStep | null = null;
  for (const field of erroredFields) {
    const step = stepForField(field);
    if (step !== null && (first === null || step < first)) first = step;
  }
  return first;
}

/** Message shown when a failed submit sends the speaker back to an earlier step. */
export function offStepErrorMessage(step: CfpStep): string {
  return `Please fix the highlighted fields on step ${step} before submitting.`;
}
