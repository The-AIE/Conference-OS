'use client';
/* eslint-disable max-lines -- This existing panel owns the scoped profile, benefit, and waiver UI. */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  OTHER_INTEREST_ID,
  VOLUNTEER_PROFILE_STATUSES,
  VOLUNTEER_PROGRAM_LIMITS,
  type VolunteerBenefitOption,
  type VolunteerInterestOption,
  type VolunteerProfileStatusValue,
} from '@/lib/volunteer-program-core';
import type {
  OrganizerBenefitGrant,
  OrganizerVolunteerProfile,
} from '@/lib/volunteer-program-service';
import {
  getOrganizerVolunteerProfileAction,
  grantVolunteerBenefitAction,
  setVolunteerBenefitStatusAction,
  setVolunteerProfileStatusAction,
  updateOrganizerVolunteerProfileAction,
} from './program-actions';

const fieldClass = 'mt-1 min-h-11';

const STATUS_LABELS: Record<VolunteerProfileStatusValue, string> = {
  INTERESTED: 'Interested',
  CONTACTED: 'Contacted',
  APPROVED: 'Approved',
  DECLINED: 'Declined',
  WITHDRAWN: 'Withdrawn',
};

function formatWhen(iso: string | null, timeZone: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', { timeZone, timeZoneName: 'short' });
}

type OperationalValues = {
  name: string;
  email: string;
  phone: string;
  interests: string[];
  availability: string;
  skills: string;
  otherHelp: string;
  internalNotes: string;
};

type OperationalField = keyof OperationalValues;

type FieldDraft<T> = {
  value: T;
  baseline: T;
  dirty: boolean;
  validation: { valid: boolean; message: string };
};

type OperationalDrafts = {
  [K in OperationalField]: FieldDraft<OperationalValues[K]>;
};

export type VolunteerProfileStatusUpdate = {
  id: string;
  eventId: string;
  status: VolunteerProfileStatusValue;
  statusUpdatedAt?: string | null;
  statusUpdatedById?: string | null;
  updatedAt?: string;
};

const EMPTY_VALUES: OperationalValues = {
  name: '',
  email: '',
  phone: '',
  interests: [],
  availability: '',
  skills: '',
  otherHelp: '',
  internalNotes: '',
};

const OPERATIONAL_FIELDS = Object.keys(EMPTY_VALUES) as OperationalField[];

function operationalValues(profile: OrganizerVolunteerProfile): OperationalValues {
  return {
    name: profile.name,
    email: profile.email,
    phone: profile.phone ?? '',
    interests: [...profile.interests],
    availability: profile.availability,
    skills: profile.skills,
    otherHelp: profile.otherHelp,
    internalNotes: profile.internalNotes,
  };
}

function valuesEqual<T>(left: T, right: T): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  return left === right;
}

function draftsFrom(values: OperationalValues): OperationalDrafts {
  return Object.fromEntries(
    OPERATIONAL_FIELDS.map((field) => [
      field,
      {
        value: values[field],
        baseline: values[field],
        dirty: false,
        validation: { valid: true, message: '' },
      },
    ]),
  ) as OperationalDrafts;
}

function adoptServerValues(
  current: OperationalDrafts,
  server: OperationalValues,
  shouldAdopt: (field: OperationalField) => boolean,
): OperationalDrafts {
  return Object.fromEntries(
    OPERATIONAL_FIELDS.map((field) => [
      field,
      shouldAdopt(field)
        ? {
            value: server[field],
            baseline: server[field],
            dirty: false,
            validation: { valid: true, message: '' },
          }
        : current[field],
    ]),
  ) as OperationalDrafts;
}

function reconcileSavedValues(
  current: OperationalDrafts,
  server: OperationalValues,
  submitted: OperationalValues,
  submittedFields: Set<OperationalField>,
): OperationalDrafts {
  return Object.fromEntries(
    OPERATIONAL_FIELDS.map((field) => {
      if (!submittedFields.has(field)) {
        return [
          field,
          current[field].dirty
            ? current[field]
            : {
                value: server[field],
                baseline: server[field],
                dirty: false,
                validation: { valid: true, message: '' },
              },
        ];
      }

      if (valuesEqual(current[field].value, submitted[field])) {
        return [
          field,
          {
            value: server[field],
            baseline: server[field],
            dirty: false,
            validation: { valid: true, message: '' },
          },
        ];
      }

      const dirty = !valuesEqual(current[field].value, server[field]);
      return [
        field,
        {
          ...current[field],
          baseline: server[field],
          dirty,
          validation: dirty
            ? current[field].validation
            : { valid: true, message: '' },
        },
      ];
    }),
  ) as OperationalDrafts;
}

export default function VolunteerProfilePanel({
  eventId,
  profileId,
  interests,
  benefits,
  timeZone,
  onClose,
  onStatusUpdated,
}: {
  eventId: string;
  profileId: string;
  interests: VolunteerInterestOption[];
  benefits: VolunteerBenefitOption[];
  timeZone: string;
  onClose: () => void;
  onStatusUpdated?: (update: VolunteerProfileStatusUpdate) => void;
}) {
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const requestKey = `${eventId}:${profileId}`;
  const requestScopeRef = useRef<symbol | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [pending, setPending] = useState<'save' | 'status' | 'benefit' | null>(null);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [errorFocus, setErrorFocus] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [profile, setProfile] = useState<OrganizerVolunteerProfile | null>(null);
  const [drafts, setDrafts] = useState(() => draftsFrom(EMPTY_VALUES));
  const draftsRef = useRef(drafts);
  const [status, setStatus] = useState<VolunteerProfileStatusValue>('INTERESTED');
  const [grantKey, setGrantKey] = useState('');

  useLayoutEffect(() => {
    // A new lifetime also invalidates a request when the same profile is reopened.
    requestScopeRef.current = Symbol(requestKey);
    return () => {
      requestScopeRef.current = null;
    };
  }, [requestKey]);

  const setAllDrafts = (next: OperationalDrafts) => {
    draftsRef.current = next;
    setDrafts(next);
  };

  const setDraft = <K extends OperationalField>(
    field: K,
    value: OperationalValues[K],
    validation = draftsRef.current[field].validation,
  ) => {
    const current = draftsRef.current;
    const next = {
      ...current,
      [field]: {
        ...current[field],
        value,
        dirty: !valuesEqual(value, current[field].baseline),
        validation,
      },
    } as OperationalDrafts;
    setAllDrafts(next);
  };

  const startPending = (kind: 'save' | 'status' | 'benefit'): boolean => {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(kind);
    return true;
  };

  const finishPending = () => {
    pendingRef.current = false;
    setPending(null);
  };

  useEffect(() => {
    let cancelled = false;
    void getOrganizerVolunteerProfileAction(eventId, profileId)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          pendingRef.current = false;
          setPending(null);
          setError(result.message);
          setErrorFocus((current) => current + 1);
          setProfile(null);
          setLoadedKey(requestKey);
          return;
        }
        const nextDrafts = draftsFrom(operationalValues(result.value));
        draftsRef.current = nextDrafts;
        setDrafts(nextDrafts);
        setProfile(result.value);
        setStatus(result.value.status);
        setError(null);
        setNotice(null);
        pendingRef.current = false;
        setPending(null);
        setLoadedKey(requestKey);
      })
      .catch(() => {
        if (!cancelled) {
          pendingRef.current = false;
          setPending(null);
          setError('Volunteer interest could not be loaded.');
          setErrorFocus((current) => current + 1);
          setProfile(null);
          setLoadedKey(requestKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, profileId, requestKey]);

  const loading = loadedKey !== requestKey;
  const visibleProfile = loadedKey === requestKey ? profile : null;
  const visibleError = loadedKey === requestKey ? error : null;

  // Focus after commit. A microtask beside setState ran before this node
  // existed, and the same message must move focus again.
  useLayoutEffect(() => {
    if (!visibleError || errorFocus === 0) return;
    errorRef.current?.focus();
  }, [visibleError, errorFocus]);

  const showError = (message: string) => {
    setNotice(null);
    setError(message);
    setErrorFocus((current) => current + 1);
  };

  const replaceGrant = (next: OrganizerBenefitGrant) => {
    setProfile((current) => {
      if (!current) return current;
      const exists = current.grants.some((grant) => grant.benefitKey === next.benefitKey);
      const grants = exists
        ? current.grants.map((grant) => (grant.benefitKey === next.benefitKey ? next : grant))
        : [...current.grants, next];
      return { ...current, grants };
    });
  };

  // Preserve retired server values even if the local draft has unchecked them.
  const retired = (profile?.interests ?? []).filter(
    (id) => !interests.some((interest) => interest.id === id),
  );
  const identityLocked = (profile?.acceptances.length ?? 0) > 0;
  const enabledBenefits = benefits.filter((benefit) => benefit.enabled);

  const onSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!profile || !startPending('save')) return;
    setError(null);
    const submitted = Object.fromEntries(
      OPERATIONAL_FIELDS.map((field) => [field, draftsRef.current[field].value]),
    ) as OperationalValues;
    const payload: Record<string, unknown> = {
      phone: submitted.phone.trim() ? submitted.phone.trim() : null,
      availability: submitted.availability,
      skills: submitted.skills,
      otherHelp: submitted.otherHelp,
      internalNotes: submitted.internalNotes,
    };
    if (!identityLocked) {
      payload.name = submitted.name;
      payload.email = submitted.email;
    }
    if (retired.length === 0) payload.interests = submitted.interests;
    const submittedFields = new Set<OperationalField>([
      'phone',
      'availability',
      'skills',
      'otherHelp',
      'internalNotes',
      ...(!identityLocked ? (['name', 'email'] as OperationalField[]) : []),
      ...(retired.length === 0 ? (['interests'] as OperationalField[]) : []),
    ]);
    const operationKey = requestScopeRef.current;
    void updateOrganizerVolunteerProfileAction(eventId, profile.id, payload)
      .then((result) => {
        if (requestScopeRef.current !== operationKey) return;
        if (!result.ok) {
          showError(result.message);
          return;
        }
        const serverValues = operationalValues(result.value);
        const current = draftsRef.current;
        const next = reconcileSavedValues(
          current,
          serverValues,
          submitted,
          submittedFields,
        );
        setProfile(result.value);
        setAllDrafts(next);
        setStatus(result.value.status);
        setNotice('Profile saved.');
      })
      .catch(() => {
        if (requestScopeRef.current === operationKey) {
          showError('Volunteer interest could not be updated. Please try again.');
        }
      })
      .finally(() => {
        if (requestScopeRef.current === operationKey) finishPending();
      });
  };

  const onStatus = () => {
    if (!profile || !startPending('status')) return;
    setError(null);
    const operationKey = requestScopeRef.current;
    void setVolunteerProfileStatusAction(eventId, profile.id, status)
      .then((result) => {
        if (requestScopeRef.current !== operationKey) return;
        if (!result.ok) {
          showError(result.message);
          return;
        }
        const nextProfile = result.value;
        const serverValues = operationalValues(nextProfile);
        const current = draftsRef.current;
        const next = adoptServerValues(current, serverValues, (field) => !current[field].dirty);
        setAllDrafts(next);
        setProfile((existing) => {
          if (!existing || existing.id !== nextProfile.id || existing.eventId !== nextProfile.eventId) return existing;
          return {
            ...existing,
            interests: nextProfile.interests,
            grants: nextProfile.grants,
            status: nextProfile.status,
            ...(nextProfile.statusUpdatedAt !== undefined
              ? { statusUpdatedAt: nextProfile.statusUpdatedAt }
              : {}),
            ...(nextProfile.statusUpdatedById !== undefined
              ? { statusUpdatedById: nextProfile.statusUpdatedById }
              : {}),
            ...(nextProfile.updatedAt !== undefined ? { updatedAt: nextProfile.updatedAt } : {}),
          };
        });
        setStatus(nextProfile.status);
        onStatusUpdated?.({
          id: nextProfile.id,
          eventId: nextProfile.eventId,
          status: nextProfile.status,
          statusUpdatedAt: nextProfile.statusUpdatedAt,
          statusUpdatedById: nextProfile.statusUpdatedById,
          updatedAt: nextProfile.updatedAt,
        });
        setNotice('Status updated.');
      })
      .catch(() => {
        if (requestScopeRef.current === operationKey) {
          showError('Volunteer interest could not be updated. Please try again.');
        }
      })
      .finally(() => {
        if (requestScopeRef.current === operationKey) finishPending();
      });
  };

  const onGrant = () => {
    if (!profile || !grantKey || !startPending('benefit')) return;
    setError(null);
    void grantVolunteerBenefitAction(eventId, profile.id, grantKey)
      .then((result) => {
        if (!result.ok) {
          showError(result.message);
          return;
        }
        replaceGrant(result.value);
        setNotice('Benefit recorded as pending. This does not issue a pass.');
      })
      .catch(() => showError('Volunteer interest could not be updated. Please try again.'))
      .finally(finishPending);
  };

  const onBenefitStatus = (benefitKey: string, next: 'PENDING' | 'FULFILLED') => {
    if (!profile || !startPending('benefit')) return;
    setError(null);
    void setVolunteerBenefitStatusAction(eventId, profile.id, benefitKey, next)
      .then((result) => {
        if (!result.ok) {
          showError(result.message);
          return;
        }
        replaceGrant(result.value);
        setNotice(
          next === 'FULFILLED'
            ? 'Benefit marked fulfilled. This does not issue a pass.'
            : 'Benefit reset to pending. This clears the current fulfilled time. It is not a ledger of earlier fulfillments.',
        );
      })
      .catch(() => showError('Volunteer interest could not be updated. Please try again.'))
      .finally(finishPending);
  };

  return (
    <section className="space-y-4" aria-labelledby={`${formId}-heading`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id={`${formId}-heading`} className="text-xl font-semibold text-slate-900 dark:text-white">
          Volunteer profile
        </h2>
        <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
          Close profile
        </Button>
      </div>

      {loading ? (
        <p role="status" aria-live="polite">
          Loading volunteer profile.
        </p>
      ) : null}
      {visibleError ? (
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <ErrorBanner error={visibleError} />
        </div>
      ) : null}
      {notice ? (
        <p role="status" aria-live="polite" className="text-sm text-slate-700 dark:text-slate-200">
          {notice}
        </p>
      ) : null}

      {visibleProfile ? (
        <form onSubmit={onSave} className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Status: {STATUS_LABELS[visibleProfile.status]}
            {visibleProfile.statusUpdatedAt
              ? `. Updated ${formatWhen(visibleProfile.statusUpdatedAt, timeZone)}`
              : ''}
            {visibleProfile.statusUpdatedById ? ` by ${visibleProfile.statusUpdatedById}` : ''}.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1">
              <Label htmlFor={`${formId}-status`}>Profile status</Label>
              <select
                id={`${formId}-status`}
                className={`${fieldClass} w-full rounded-lg border border-input bg-transparent px-2.5`}
                value={status}
                disabled={pending !== null}
                onChange={(event) => setStatus(event.target.value as VolunteerProfileStatusValue)}
              >
                {VOLUNTEER_PROFILE_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABELS[value]}
                  </option>
                ))}
              </select>
            </div>
            <Button type="button" className="min-h-11" disabled={pending !== null} onClick={onStatus}>
              Update status
            </Button>
          </div>

          <div>
            <Label htmlFor={`${formId}-name`}>Name</Label>
            <Input
              id={`${formId}-name`}
              value={drafts.name.value}
              readOnly={identityLocked}
              aria-readonly={identityLocked}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.nameMax}
              onChange={(event) =>
                setDraft('name', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-email`}>Email</Label>
            <Input
              id={`${formId}-email`}
              type="email"
              value={drafts.email.value}
              readOnly={identityLocked}
              aria-readonly={identityLocked}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.emailMax}
              onChange={(event) =>
                setDraft('email', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
            />
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {identityLocked
              ? 'Name and email are read-only after a waiver acceptance is on file. An organizer-assisted correction happens outside this form. Sending the public form again does not change this profile or add an acceptance.'
              : 'Name and email can be corrected before a waiver acceptance is on file.'}
          </p>
          <div>
            <Label htmlFor={`${formId}-phone`}>Phone</Label>
            <Input
              id={`${formId}-phone`}
              value={drafts.phone.value}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.phoneMax}
              onChange={(event) =>
                setDraft('phone', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
            />
          </div>

          <fieldset className="space-y-2" disabled={retired.length > 0}>
            <legend className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Interests
            </legend>
            {interests.map((interest) => (
              <label
                key={interest.id}
                className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100"
              >
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={drafts.interests.value.includes(interest.id)}
                  onChange={() =>
                    setDraft(
                      'interests',
                      draftsRef.current.interests.value.includes(interest.id)
                        ? draftsRef.current.interests.value.filter((id) => id !== interest.id)
                        : [...draftsRef.current.interests.value, interest.id],
                    )
                  }
                />
                <span>
                  {interest.label}
                  {interest.enabled ? '' : ' (disabled)'}
                </span>
              </label>
            ))}
          </fieldset>
          {retired.length > 0 ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              This profile still records an interest that is no longer configured (
              {retired.join(', ')}). Disable an option instead of removing it.
              Saving keeps those interests unchanged.
            </p>
          ) : null}
          <div>
            <Label htmlFor={`${formId}-other`}>Other help</Label>
            <Textarea
              id={`${formId}-other`}
              value={drafts.otherHelp.value}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) =>
                setDraft('otherHelp', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
              aria-required={drafts.interests.value.includes(OTHER_INTEREST_ID)}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-availability`}>Availability</Label>
            <Textarea
              id={`${formId}-availability`}
              value={drafts.availability.value}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) =>
                setDraft('availability', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-skills`}>Skills</Label>
            <Textarea
              id={`${formId}-skills`}
              value={drafts.skills.value}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) =>
                setDraft('skills', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-notes`}>Internal notes</Label>
            <Textarea
              id={`${formId}-notes`}
              value={drafts.internalNotes.value}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.notesMax}
              rows={4}
              onChange={(event) =>
                setDraft('internalNotes', event.target.value, {
                  valid: event.currentTarget.validity.valid,
                  message: event.currentTarget.validationMessage,
                })
              }
              className={fieldClass}
            />
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Internal notes stay off the roster export.
            </p>
          </div>
          <Button type="submit" className="min-h-11 px-6" disabled={pending !== null}>
            {pending === 'save' ? 'Saving…' : 'Save profile'}
          </Button>

          <section className="space-y-3" aria-labelledby={`${formId}-benefits`}>
            <h3 id={`${formId}-benefits`} className="text-lg font-semibold text-slate-900 dark:text-white">
              Benefits
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              A pass benefit is issued manually by an organizer. Granting a
              benefit records it as pending. Marking it fulfilled records that
              work. Neither step issues a ticket.
            </p>
            {visibleProfile.grants.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">No benefits granted.</p>
            ) : null}
            {visibleProfile.grants.map((grant) => (
              <article key={grant.id} className="space-y-1 rounded-md border border-slate-200 p-3 dark:border-slate-600">
                <h4 className="font-medium text-slate-900 dark:text-white">{grant.labelSnapshot}</h4>
                <p className="whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">
                  {grant.conditionsSnapshot}
                </p>
                <p className="text-sm text-slate-700 dark:text-slate-200">
                  {grant.status === 'FULFILLED' ? 'Fulfilled' : 'Pending'}
                  {grant.fulfilledAt ? ` at ${formatWhen(grant.fulfilledAt, timeZone)}` : ''}
                  {grant.fulfilledById ? ` by ${grant.fulfilledById}` : ''}
                </p>
                {grant.status === 'PENDING' ? (
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={pending !== null}
                    onClick={() => onBenefitStatus(grant.benefitKey, 'FULFILLED')}
                  >
                    Mark fulfilled
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={pending !== null}
                    onClick={() => onBenefitStatus(grant.benefitKey, 'PENDING')}
                  >
                    Reset to pending
                  </Button>
                )}
              </article>
            ))}
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1">
                <Label htmlFor={`${formId}-grant`}>Grant a configured benefit</Label>
                <select
                  id={`${formId}-grant`}
                  className={`${fieldClass} w-full rounded-lg border border-input bg-transparent px-2.5`}
                  value={grantKey}
                  onChange={(event) => setGrantKey(event.target.value)}
                >
                  <option value="">Choose a benefit</option>
                  {enabledBenefits.map((benefit) => (
                    <option key={benefit.id} value={benefit.id}>
                      {benefit.label}
                    </option>
                  ))}
                </select>
              </div>
              <Button type="button" className="min-h-11" disabled={pending !== null || !grantKey} onClick={onGrant}>
                Grant benefit
              </Button>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Granting again keeps the stored label, conditions, and fulfilled
              state. Reset to pending is a correction of the current state.
            </p>
          </section>

          <section className="space-y-3" aria-labelledby={`${formId}-acceptances`}>
            <h3 id={`${formId}-acceptances`} className="text-lg font-semibold text-slate-900 dark:text-white">
              Waiver acceptances
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              These acceptance records are authoritative. A later public
              submission with the same email does not add a waiver acceptance.
            </p>
            {visibleProfile.acceptances.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">No waiver acceptance is on file.</p>
            ) : (
              visibleProfile.acceptances.map((acceptance) => (
                <article key={acceptance.id} className="space-y-1 rounded-md border border-slate-200 p-3 dark:border-slate-600">
                  <h4 className="font-medium text-slate-900 dark:text-white">
                    Accepted version {acceptance.version ?? 'unknown'}
                  </h4>
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    Accepted {formatWhen(acceptance.acceptedAt, timeZone)}. Typed name:{' '}
                    {acceptance.typedName}
                  </p>
                  <p className="whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100">
                    {acceptance.textSnapshot}
                  </p>
                </article>
              ))
            )}
          </section>
        </form>
      ) : null}
    </section>
  );
}
