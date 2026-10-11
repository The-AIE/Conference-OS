/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  CFP_STEP_FIELDS,
  CFP_STEPS,
  firstStepWithErrors,
  offStepErrorMessage,
  stepForField,
} from '../../src/lib/cfp-form-steps';
import { cfpSubmissionSchema } from '../../src/lib/cfp-validation';

describe('cfp-form-steps (#2115)', () => {
  it('assigns every schema field to exactly one step', () => {
    const schemaKeys = Object.keys(cfpSubmissionSchema.shape).sort();
    const stepKeys = CFP_STEPS.flatMap((s) => [...CFP_STEP_FIELDS[s]]);
    expect([...stepKeys].sort()).toEqual(schemaKeys);
    expect(new Set(stepKeys).size).toBe(stepKeys.length);
  });

  it('maps fields to their step and unknown keys to null', () => {
    expect(stepForField('linkedinUrl')).toBe(1);
    expect(stepForField('talkAbstract')).toBe(2);
    expect(stepForField('recordingRelease')).toBe(3);
    expect(stepForField('root')).toBeNull();
  });

  it('picks the lowest step that owns an error', () => {
    expect(firstStepWithErrors(['recordingRelease', 'linkedinUrl'])).toBe(1);
    expect(firstStepWithErrors(['avNeeds', 'talkTitle'])).toBe(2);
    expect(firstStepWithErrors(['shirtSize'])).toBe(3);
    expect(firstStepWithErrors([])).toBeNull();
    expect(firstStepWithErrors(['root'])).toBeNull();
  });

  it('names the step in the off-step message', () => {
    expect(offStepErrorMessage(1)).toContain('step 1');
  });

  it('the production repro is caught: a bad LinkedIn URL points back to step 1', () => {
    const result = cfpSubmissionSchema.safeParse({
      firstName: 'TEST',
      lastName: 'Submission',
      email: 'qa@example.com',
      bio: 'x'.repeat(60),
      photoUrl: 'https://example.com/a.jpg',
      organization: 'Org',
      jobTitle: 'Title',
      linkedinUrl: 'not-a-url',
      talkTitle: 'A valid talk title',
      talkAbstract: 'y'.repeat(120),
      talkFormat: 'LIGHTNING',
      talkLevel: 'ALL_LEVELS',
      travelNeeds: false,
      recordingRelease: true,
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const errored = result.error.issues.map((i) => String(i.path[0]));
    expect(errored).toContain('linkedinUrl');
    expect(firstStepWithErrors(errored)).toBe(1);
  });
});
