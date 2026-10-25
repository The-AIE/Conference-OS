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
import { normalizeOptionalHttpUrl } from '../../src/lib/url-validation';

function validProposal(photoUrl: string) {
  return {
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    bio: 'x'.repeat(60),
    photoUrl,
    organization: 'Analytical Engines',
    jobTitle: 'Mathematician',
    linkedinUrl: 'https://www.linkedin.com/in/ada',
    talkTitle: 'A valid talk title',
    talkAbstract: 'y'.repeat(120),
    talkFormat: 'LIGHTNING' as const,
    talkLevel: 'ALL_LEVELS' as const,
    travelNeeds: false,
    recordingRelease: true as const,
  };
}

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

  it('an uploaded UploadThing URL satisfies the photo requirement', () => {
    const uploaded = 'https://utfs.io/f/speaker-headshot';
    expect(
      normalizeOptionalHttpUrl(uploaded, { label: 'Photo URL', kind: 'image' })
    ).toBe(uploaded);
    expect(
      normalizeOptionalHttpUrl('https://app123.ufs.sh/f/speaker-headshot', {
        label: 'Photo URL',
        kind: 'image',
      })
    ).toBe('https://app123.ufs.sh/f/speaker-headshot');

    const result = cfpSubmissionSchema.safeParse(validProposal(uploaded));
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.photoUrl).toBe(uploaded);
  });

  it('neither an upload nor a pasted URL is a step 1 error', () => {
    const { photoUrl: _photo, ...withoutPhoto } = validProposal(
      'https://example.com/a.jpg'
    );
    for (const payload of [
      withoutPhoto,
      validProposal(''),
      validProposal('   '),
    ]) {
      const result = cfpSubmissionSchema.safeParse(payload);
      expect(result.success).toBe(false);
      if (result.success) continue;
      const errored = result.error.issues.map((issue) => String(issue.path[0]));
      expect(errored).toContain('photoUrl');
      expect(firstStepWithErrors(errored)).toBe(1);
    }
  });
});
