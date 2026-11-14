'use client';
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

export default function VolunteerProfilePanel({
  eventId,
  profileId,
  interests,
  benefits,
  timeZone,
  onClose,
}: {
  eventId: string;
  profileId: string;
  interests: VolunteerInterestOption[];
  benefits: VolunteerBenefitOption[];
  timeZone: string;
  onClose: () => void;
}) {
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorFocus, setErrorFocus] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [profile, setProfile] = useState<OrganizerVolunteerProfile | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [availability, setAvailability] = useState('');
  const [skills, setSkills] = useState('');
  const [otherHelp, setOtherHelp] = useState('');
  const [internalNotes, setInternalNotes] = useState('');
  const [status, setStatus] = useState<VolunteerProfileStatusValue>('INTERESTED');
  const [grantKey, setGrantKey] = useState('');

  const applyProfile = (next: OrganizerVolunteerProfile) => {
    setProfile(next);
    setName(next.name);
    setEmail(next.email);
    setPhone(next.phone ?? '');
    setSelected(next.interests);
    setAvailability(next.availability);
    setSkills(next.skills);
    setOtherHelp(next.otherHelp);
    setInternalNotes(next.internalNotes);
    setStatus(next.status);
  };

  useEffect(() => {
    let cancelled = false;
    void getOrganizerVolunteerProfileAction(eventId, profileId)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setError(result.message);
          setErrorFocus((current) => current + 1);
          setProfile(null);
          return;
        }
        applyProfile(result.value);
      })
      .catch(() => {
        if (!cancelled) {
          setError('Volunteer interest could not be loaded.');
          setErrorFocus((current) => current + 1);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, profileId]);

  // Focus after commit. A microtask beside setState ran before this node
  // existed, and the same message must move focus again.
  useLayoutEffect(() => {
    if (!error || errorFocus === 0) return;
    errorRef.current?.focus();
  }, [error, errorFocus]);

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

  const retired = (profile?.interests ?? []).filter(
    (id) => !interests.some((interest) => interest.id === id),
  );
  const identityLocked = (profile?.acceptances.length ?? 0) > 0;
  const enabledBenefits = benefits.filter((benefit) => benefit.enabled);

  const onSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !profile) return;
    setPending(true);
    setError(null);
    const payload: Record<string, unknown> = {
      phone: phone.trim() ? phone.trim() : null,
      availability,
      skills,
      otherHelp,
      internalNotes,
    };
    if (!identityLocked) {
      payload.name = name;
      payload.email = email;
    }
    if (retired.length === 0) payload.interests = selected;
    void updateOrganizerVolunteerProfileAction(eventId, profile.id, payload)
      .then((result) => {
        if (!result.ok) {
          showError(result.message);
          return;
        }
        applyProfile(result.value);
        setNotice('Profile saved.');
      })
      .catch(() => showError('Volunteer interest could not be updated. Please try again.'))
      .finally(() => setPending(false));
  };

  const onStatus = () => {
    if (pending || !profile) return;
    setPending(true);
    setError(null);
    void setVolunteerProfileStatusAction(eventId, profile.id, status)
      .then((result) => {
        if (!result.ok) {
          showError(result.message);
          return;
        }
        applyProfile(result.value);
        setNotice('Status updated.');
      })
      .catch(() => showError('Volunteer interest could not be updated. Please try again.'))
      .finally(() => setPending(false));
  };

  const onGrant = () => {
    if (pending || !profile || !grantKey) return;
    setPending(true);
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
      .finally(() => setPending(false));
  };

  const onBenefitStatus = (benefitKey: string, next: 'PENDING' | 'FULFILLED') => {
    if (pending || !profile) return;
    setPending(true);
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
      .finally(() => setPending(false));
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
      {error ? (
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <ErrorBanner error={error} />
        </div>
      ) : null}
      {notice ? (
        <p role="status" aria-live="polite" className="text-sm text-slate-700 dark:text-slate-200">
          {notice}
        </p>
      ) : null}

      {profile ? (
        <form onSubmit={onSave} className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Status: {STATUS_LABELS[profile.status]}
            {profile.statusUpdatedAt
              ? `. Updated ${formatWhen(profile.statusUpdatedAt, timeZone)}`
              : ''}
            {profile.statusUpdatedById ? ` by ${profile.statusUpdatedById}` : ''}.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1">
              <Label htmlFor={`${formId}-status`}>Profile status</Label>
              <select
                id={`${formId}-status`}
                className={`${fieldClass} w-full rounded-lg border border-input bg-transparent px-2.5`}
                value={status}
                onChange={(event) => setStatus(event.target.value as VolunteerProfileStatusValue)}
              >
                {VOLUNTEER_PROFILE_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABELS[value]}
                  </option>
                ))}
              </select>
            </div>
            <Button type="button" className="min-h-11" disabled={pending} onClick={onStatus}>
              Update status
            </Button>
          </div>

          <div>
            <Label htmlFor={`${formId}-name`}>Name</Label>
            <Input
              id={`${formId}-name`}
              value={name}
              readOnly={identityLocked}
              aria-readonly={identityLocked}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.nameMax}
              onChange={(event) => setName(event.target.value)}
              className={fieldClass}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-email`}>Email</Label>
            <Input
              id={`${formId}-email`}
              type="email"
              value={email}
              readOnly={identityLocked}
              aria-readonly={identityLocked}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.emailMax}
              onChange={(event) => setEmail(event.target.value)}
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
              value={phone}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.phoneMax}
              onChange={(event) => setPhone(event.target.value)}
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
                  checked={selected.includes(interest.id)}
                  onChange={() =>
                    setSelected((current) =>
                      current.includes(interest.id)
                        ? current.filter((id) => id !== interest.id)
                        : [...current, interest.id],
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
              value={otherHelp}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) => setOtherHelp(event.target.value)}
              className={fieldClass}
              aria-required={selected.includes(OTHER_INTEREST_ID)}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-availability`}>Availability</Label>
            <Textarea
              id={`${formId}-availability`}
              value={availability}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) => setAvailability(event.target.value)}
              className={fieldClass}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-skills`}>Skills</Label>
            <Textarea
              id={`${formId}-skills`}
              value={skills}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) => setSkills(event.target.value)}
              className={fieldClass}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-notes`}>Internal notes</Label>
            <Textarea
              id={`${formId}-notes`}
              value={internalNotes}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.notesMax}
              rows={4}
              onChange={(event) => setInternalNotes(event.target.value)}
              className={fieldClass}
            />
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Internal notes stay off the roster export.
            </p>
          </div>
          <Button type="submit" className="min-h-11 px-6" disabled={pending}>
            {pending ? 'Saving…' : 'Save profile'}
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
            {profile.grants.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">No benefits granted.</p>
            ) : null}
            {profile.grants.map((grant) => (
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
                    disabled={pending}
                    onClick={() => onBenefitStatus(grant.benefitKey, 'FULFILLED')}
                  >
                    Mark fulfilled
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={pending}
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
              <Button type="button" className="min-h-11" disabled={pending || !grantKey} onClick={onGrant}>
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
            {profile.acceptances.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">No waiver acceptance is on file.</p>
            ) : (
              profile.acceptances.map((acceptance) => (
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
