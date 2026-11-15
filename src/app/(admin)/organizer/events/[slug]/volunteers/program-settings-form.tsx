'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  SUGGESTED_VOLUNTEER_ELIGIBILITY,
  SUGGESTED_VOLUNTEER_INTRO,
  VOLUNTEER_PROGRAM_LIMITS,
  suggestedVolunteerBenefits,
  suggestedVolunteerInterests,
  type VolunteerBenefitOption,
  type VolunteerInterestOption,
} from '@/lib/volunteer-program-core';
import type { ClientOrganizerVolunteerProgram } from './program-actions';
import { saveVolunteerProgramAction } from './program-actions';
import { isoToZonedDateTimeLocal, zonedDateTimeLocalToIso } from './program-deadline';

const fieldClass = 'mt-1 min-h-11';
const ID_PATTERN = /^[a-z0-9-]{1,64}$/;

type InterestRow = VolunteerInterestOption & { saved: boolean };
type BenefitRow = VolunteerBenefitOption & { saved: boolean };

function newRowId(): string {
  return crypto.randomUUID();
}

function interestRows(program: ClientOrganizerVolunteerProgram): InterestRow[] {
  if (!program.persisted) return [];
  return program.interests.map((interest) => ({ ...interest, saved: true }));
}

function benefitRows(program: ClientOrganizerVolunteerProgram): BenefitRow[] {
  if (!program.persisted) return [];
  return program.benefits.map((benefit) => ({ ...benefit, saved: true }));
}

function FieldMessage({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-sm text-red-700 dark:text-red-300">
      {message}
    </p>
  );
}

export default function ProgramSettingsForm({
  eventId,
  timeZone,
  program,
  onSaved,
  onSubmitStart,
}: {
  eventId: string;
  timeZone: string;
  program: ClientOrganizerVolunteerProgram;
  onSaved: (program: ClientOrganizerVolunteerProgram) => void;
  onSubmitStart?: () => void;
}) {
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorFocus, setErrorFocus] = useState(0);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(program.persisted ? program.enabled : false);
  const [signupOpen, setSignupOpen] = useState(
    program.persisted ? program.signupOpen : false,
  );
  const [deadlineLocal, setDeadlineLocal] = useState(
    program.persisted ? isoToZonedDateTimeLocal(program.deadline, timeZone) : '',
  );
  const [intro, setIntro] = useState(program.persisted ? program.intro : '');
  const [eligibility, setEligibility] = useState(
    program.persisted ? program.eligibility : '',
  );
  const [interests, setInterests] = useState<InterestRow[]>(() => interestRows(program));
  const [benefits, setBenefits] = useState<BenefitRow[]>(() => benefitRows(program));
  const [waiverRequired, setWaiverRequired] = useState(
    program.persisted ? program.waiverRequired : false,
  );

  // Focus after commit. A microtask beside setState ran before this node
  // existed, and the same message must move focus again.
  useLayoutEffect(() => {
    if (!error || errorFocus === 0) return;
    errorRef.current?.focus();
  }, [error, errorFocus]);

  const reportError = (message: string) => {
    setError(message);
    setErrorFocus((current) => current + 1);
  };

  const approvedCurrent = program.versions.some(
    (version) => version.id === program.currentWaiverVersionId && version.approvedAt,
  );
  const waiverToggleDisabled = !waiverRequired && !approvedCurrent;
  const storedLocal = isoToZonedDateTimeLocal(program.deadline, timeZone);
  const deadlineIso = !deadlineLocal
    ? null
    : deadlineLocal === storedLocal
      ? program.deadline
      : zonedDateTimeLocalToIso(deadlineLocal, timeZone);

  const loadSuggestions = () => {
    setIntro((current) => (current.trim() ? current : SUGGESTED_VOLUNTEER_INTRO));
    setEligibility((current) =>
      current.trim() ? current : SUGGESTED_VOLUNTEER_ELIGIBILITY,
    );
    setInterests((current) =>
      current.length > 0
        ? current
        : suggestedVolunteerInterests().map((interest) => ({ ...interest, saved: false })),
    );
    setBenefits((current) =>
      current.length > 0
        ? current
        : suggestedVolunteerBenefits().map((benefit) => ({ ...benefit, saved: false })),
    );
  };

  const validate = (): Record<string, string> => {
    const next: Record<string, string> = {};
    if (deadlineLocal && !deadlineIso) {
      next.deadline = `Enter a valid deadline in ${timeZone}, or leave it empty.`;
    }
    if (intro.length > VOLUNTEER_PROGRAM_LIMITS.introMax) {
      next.intro = 'Introduction is at most 5000 characters.';
    }
    if (eligibility.length > VOLUNTEER_PROGRAM_LIMITS.eligibilityMax) {
      next.eligibility = 'Eligibility is at most 5000 characters.';
    }
    const interestIds = new Set<string>();
    interests.forEach((interest, index) => {
      if (!ID_PATTERN.test(interest.id)) {
        next[`interest-${index}-id`] = 'Id must be 1 to 64 lowercase letters, digits, or hyphens.';
      }
      if (interestIds.has(interest.id)) {
        next[`interest-${index}-id`] = 'Interest ids must be unique.';
      }
      interestIds.add(interest.id);
      const label = interest.label.trim();
      if (label.length < 1 || label.length > VOLUNTEER_PROGRAM_LIMITS.labelMax) {
        next[`interest-${index}-label`] = 'Labels are 1 to 120 characters.';
      }
    });
    const benefitIds = new Set<string>();
    benefits.forEach((benefit, index) => {
      if (!ID_PATTERN.test(benefit.id)) {
        next[`benefit-${index}-id`] = 'Id must be 1 to 64 lowercase letters, digits, or hyphens.';
      }
      if (benefitIds.has(benefit.id)) {
        next[`benefit-${index}-id`] = 'Benefit ids must be unique.';
      }
      benefitIds.add(benefit.id);
      const label = benefit.label.trim();
      if (label.length < 1 || label.length > VOLUNTEER_PROGRAM_LIMITS.labelMax) {
        next[`benefit-${index}-label`] = 'Labels are 1 to 120 characters.';
      }
      const conditions = benefit.conditions.trim();
      if (conditions.length > VOLUNTEER_PROGRAM_LIMITS.conditionsMax) {
        next[`benefit-${index}-conditions`] = 'Benefit conditions are at most 1000 characters.';
      }
      if (benefit.enabled && conditions.length < 1) {
        next[`benefit-${index}-conditions`] =
          'Turned-on offers need conditions of 1 to 1000 characters.';
      }
    });
    if (interests.length > VOLUNTEER_PROGRAM_LIMITS.maxInterests) {
      next.interests = 'Configure at most 30 interests.';
    }
    if (benefits.length > VOLUNTEER_PROGRAM_LIMITS.maxBenefits) {
      next.benefits = 'Configure at most 20 benefits.';
    }
    return next;
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    onSubmitStart?.();
    const nextErrors = validate();
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      reportError('Fix the highlighted fields before saving.');
      return;
    }
    setError(null);
    setPending(true);
    const payload = {
      enabled,
      signupOpen,
      deadline: deadlineLocal ? deadlineIso : null,
      intro: intro.trim(),
      eligibility: eligibility.trim(),
      interests: interests.map((interest) => ({
        id: interest.id,
        label: interest.label.trim(),
        enabled: interest.enabled,
      })),
      benefits: benefits.map((benefit) => ({
        id: benefit.id,
        label: benefit.label.trim(),
        conditions: benefit.conditions.trim(),
        enabled: benefit.enabled,
      })),
      waiverRequired,
    };
    void saveVolunteerProgramAction(eventId, payload)
      .then((result) => {
        if (!result.ok) {
          reportError(result.message);
          return;
        }
        onSaved(result.value);
      })
      .catch(() => {
        reportError('Volunteer interest could not be updated. Please try again.');
      })
      .finally(() => setPending(false));
  };

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">
          Program settings
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          General interest is separate from published needs. Applying does not
          assign a role or issue a pass. Saving an empty interest or offer
          list leaves it empty.
        </p>
      </div>

      {error ? (
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <ErrorBanner error={error} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-6">
        <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Enable volunteer interest
        </label>
        <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={signupOpen}
            onChange={(event) => setSignupOpen(event.target.checked)}
          />
          Accept applications
        </label>
      </div>

      <div>
        <Label htmlFor={`${formId}-deadline`}>Application deadline</Label>
        <Input
          id={`${formId}-deadline`}
          type="datetime-local"
          value={deadlineLocal}
          onChange={(event) => setDeadlineLocal(event.target.value)}
          className={fieldClass}
          aria-describedby={`${formId}-deadline-help ${formId}-deadline-error`}
        />
        <p id={`${formId}-deadline-help`} className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          Timezone: {timeZone}. Leave empty for no deadline.
          {deadlineLocal
            ? ` Saves as ${deadlineIso ?? 'an invalid time'} UTC.`
            : ' Saves as no deadline.'}
        </p>
        <FieldMessage id={`${formId}-deadline-error`} message={fieldErrors.deadline} />
      </div>

      <div>
        <Label htmlFor={`${formId}-intro`}>Introduction</Label>
        <Textarea
          id={`${formId}-intro`}
          value={intro}
          maxLength={VOLUNTEER_PROGRAM_LIMITS.introMax}
          rows={4}
          onChange={(event) => setIntro(event.target.value)}
          className={fieldClass}
          aria-describedby={`${formId}-intro-error`}
        />
        <FieldMessage id={`${formId}-intro-error`} message={fieldErrors.intro} />
      </div>

      <div>
        <Label htmlFor={`${formId}-eligibility`}>Eligibility</Label>
        <Textarea
          id={`${formId}-eligibility`}
          value={eligibility}
          maxLength={VOLUNTEER_PROGRAM_LIMITS.eligibilityMax}
          rows={4}
          onChange={(event) => setEligibility(event.target.value)}
          className={fieldClass}
          aria-describedby={`${formId}-eligibility-error`}
        />
        <FieldMessage id={`${formId}-eligibility-error`} message={fieldErrors.eligibility} />
      </div>

      <section className="space-y-3" aria-labelledby={`${formId}-interests`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={`${formId}-interests`} className="text-lg font-semibold text-slate-900 dark:text-white">
            Interests
          </h3>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={interests.length >= VOLUNTEER_PROGRAM_LIMITS.maxInterests}
            onClick={() =>
              setInterests((current) => [
                ...current,
                { id: newRowId(), label: '', enabled: true, saved: false },
              ])
            }
          >
            Add interest
          </Button>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Ids are created once. Editing a label does not change the id. Remove
          a row only before it is saved. After that, disable it so earlier
          profiles keep the id.
        </p>
        <FieldMessage id={`${formId}-interests-error`} message={fieldErrors.interests} />
        {interests.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">No interests saved.</p>
        ) : null}
        {interests.map((interest, index) => (
          <div key={interest.id} className="space-y-2 rounded-md border border-slate-200 p-3 dark:border-slate-600">
            <Label htmlFor={`${formId}-interest-label-${index}`}>Interest label {index + 1}</Label>
            <Input
              id={`${formId}-interest-label-${index}`}
              value={interest.label}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.labelMax}
              onChange={(event) =>
                setInterests((current) =>
                  current.map((row, rowIndex) =>
                    rowIndex === index ? { ...row, label: event.target.value } : row,
                  ),
                )
              }
              className={fieldClass}
              aria-describedby={`${formId}-interest-label-error-${index}`}
            />
            <FieldMessage
              id={`${formId}-interest-label-error-${index}`}
              message={fieldErrors[`interest-${index}-label`]}
            />
            <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={interest.enabled}
                onChange={(event) =>
                  setInterests((current) =>
                    current.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, enabled: event.target.checked } : row,
                    ),
                  )
                }
              />
              Enabled
            </label>
            <details>
              <summary className="min-h-11 cursor-pointer text-sm text-slate-700 dark:text-slate-300">
                Identifier
              </summary>
              <Label htmlFor={`${formId}-interest-id-${index}`}>Interest id {index + 1}</Label>
              <Input
                id={`${formId}-interest-id-${index}`}
                value={interest.id}
                readOnly
                aria-readonly="true"
                className={fieldClass}
                aria-describedby={`${formId}-interest-id-error-${index}`}
              />
              <FieldMessage
                id={`${formId}-interest-id-error-${index}`}
                message={fieldErrors[`interest-${index}-id`]}
              />
            </details>
            {interest.saved ? null : (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() =>
                  setInterests((current) => current.filter((_, rowIndex) => rowIndex !== index))
                }
              >
                Remove interest
              </Button>
            )}
          </div>
        ))}
      </section>

      <section className="space-y-3" aria-labelledby={`${formId}-benefits`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={`${formId}-benefits`} className="text-lg font-semibold text-slate-900 dark:text-white">
            Benefits
          </h3>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={benefits.length >= VOLUNTEER_PROGRAM_LIMITS.maxBenefits}
            onClick={() =>
              setBenefits((current) => [
                ...current,
                {
                  id: newRowId(),
                  label: '',
                  conditions: '',
                  enabled: false,
                  saved: false,
                },
              ])
            }
          >
            Add benefit
          </Button>
        </div>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          New offers start turned off. Applicants see an offer only after you
          turn it on and write its conditions. Applying does not issue a pass.
        </p>
        <FieldMessage id={`${formId}-benefits-error`} message={fieldErrors.benefits} />
        {benefits.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">No benefits saved.</p>
        ) : null}
        {benefits.map((benefit, index) => (
          <div key={benefit.id} className="space-y-2 rounded-md border border-slate-200 p-3 dark:border-slate-600">
            <Label htmlFor={`${formId}-benefit-label-${index}`}>Benefit label {index + 1}</Label>
            <Input
              id={`${formId}-benefit-label-${index}`}
              value={benefit.label}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.labelMax}
              onChange={(event) =>
                setBenefits((current) =>
                  current.map((row, rowIndex) =>
                    rowIndex === index ? { ...row, label: event.target.value } : row,
                  ),
                )
              }
              className={fieldClass}
              aria-describedby={`${formId}-benefit-label-error-${index}`}
            />
            <FieldMessage
              id={`${formId}-benefit-label-error-${index}`}
              message={fieldErrors[`benefit-${index}-label`]}
            />
            <Label htmlFor={`${formId}-benefit-conditions-${index}`}>
              Conditions {index + 1}
            </Label>
            <Textarea
              id={`${formId}-benefit-conditions-${index}`}
              value={benefit.conditions}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.conditionsMax}
              rows={3}
              onChange={(event) =>
                setBenefits((current) =>
                  current.map((row, rowIndex) =>
                    rowIndex === index ? { ...row, conditions: event.target.value } : row,
                  ),
                )
              }
              className={fieldClass}
              aria-describedby={`${formId}-benefit-conditions-error-${index}`}
            />
            <FieldMessage
              id={`${formId}-benefit-conditions-error-${index}`}
              message={fieldErrors[`benefit-${index}-conditions`]}
            />
            <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={benefit.enabled}
                onChange={(event) =>
                  setBenefits((current) =>
                    current.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, enabled: event.target.checked } : row,
                    ),
                  )
                }
              />
              Enabled
            </label>
            <details>
              <summary className="min-h-11 cursor-pointer text-sm text-slate-700 dark:text-slate-300">
                Identifier
              </summary>
              <Label htmlFor={`${formId}-benefit-id-${index}`}>Benefit id {index + 1}</Label>
              <Input
                id={`${formId}-benefit-id-${index}`}
                value={benefit.id}
                readOnly
                aria-readonly="true"
                className={fieldClass}
              />
              <FieldMessage
                id={`${formId}-benefit-id-error-${index}`}
                message={fieldErrors[`benefit-${index}-id`]}
              />
            </details>
            {benefit.saved ? null : (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() =>
                  setBenefits((current) => current.filter((_, rowIndex) => rowIndex !== index))
                }
              >
                Remove benefit
              </Button>
            )}
          </div>
        ))}
      </section>

      <div className="space-y-2 rounded-md border border-slate-200 p-3 dark:border-slate-600">
        <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={waiverRequired}
            disabled={waiverToggleDisabled}
            onChange={(event) => setWaiverRequired(event.target.checked)}
          />
          Require the current approved waiver on new applications
        </label>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {approvedCurrent
            ? 'An approved version is current. Turning this on asks new applicants to accept that wording.'
            : 'This stays unavailable until an approved waiver version is current. The service also rejects turning it on directly. Saving a draft does not approve wording.'}
          {' '}
          Approval of supplied wording is not a legal conclusion.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" className="min-h-11" onClick={loadSuggestions}>
          Load suggestions
        </Button>
        <Button type="submit" className="min-h-11 px-6" disabled={pending}>
          {pending ? 'Saving…' : 'Save program settings'}
        </Button>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Load suggestions fills only fields that are still empty. It does not
        replace a list or introduction you already have, and it does not save.
      </p>
    </form>
  );
}
