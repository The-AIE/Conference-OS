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
  OTHER_INTEREST_ID,
  VOLUNTEER_PROGRAM_LIMITS,
  type PublicVolunteerInterest,
  type PublicWaiverText,
} from '@/lib/volunteer-program-core';
import { submitVolunteerInterestAction } from './program-actions';

const fieldClass = 'mt-1 min-h-11';

const SUCCESS_COPY =
  'We received your interest. An organizer will follow up.';

/**
 * Focus only after commit. A microtask queued beside setState ran before this
 * node existed, so a bottom submit left the banner above the viewport.
 */
function revealCommittedResult(node: HTMLDivElement | null) {
  if (!node) return;
  node.focus();
  const rect = node.getBoundingClientRect();
  const outside =
    rect.top < 0 ||
    rect.left < 0 ||
    rect.bottom > window.innerHeight ||
    rect.right > window.innerWidth;
  if (outside) {
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

export default function VolunteerInterestForm({
  eventSlug,
  interests,
  waiver,
}: {
  eventSlug: string;
  interests: PublicVolunteerInterest[];
  waiver: PublicWaiverText | null;
}) {
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [availability, setAvailability] = useState('');
  const [skills, setSkills] = useState('');
  const [otherHelp, setOtherHelp] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [shownWaiver, setShownWaiver] = useState<PublicWaiverText | null>(waiver);
  const [waiverAccepted, setWaiverAccepted] = useState(false);
  const [typedName, setTypedName] = useState('');

  const waiverText = shownWaiver;
  const otherSelected = selected.includes(OTHER_INTEREST_ID);

  const toggleInterest = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  useLayoutEffect(() => {
    if (error) revealCommittedResult(errorRef.current);
  }, [error]);

  useLayoutEffect(() => {
    if (success) revealCommittedResult(successRef.current);
  }, [success]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setSuccess(null);
    setPending(true);
    const payload = {
      name,
      email,
      phone: phone.trim() ? phone : null,
      interests: selected,
      availability,
      skills,
      otherHelp,
      ...(waiverText
        ? {
            waiver: {
              accepted: waiverAccepted,
              typedName,
              version: waiverText.version,
            },
          }
        : {}),
    };
    void submitVolunteerInterestAction(eventSlug, payload)
      .then((result) => {
        if (!result.ok) {
          if (result.waiver) {
            setShownWaiver(result.waiver);
            setWaiverAccepted(false);
            setTypedName('');
          }
          setError(result.message);
          return;
        }
        setSuccess(SUCCESS_COPY);
        setName('');
        setEmail('');
        setPhone('');
        setAvailability('');
        setSkills('');
        setOtherHelp('');
        setSelected([]);
        setWaiverAccepted(false);
        setTypedName('');
      })
      .catch(() => {
        setError('Volunteer interest could not be submitted. Please try again.');
      })
      .finally(() => {
        setPending(false);
      });
  };

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800"
      aria-labelledby={`${formId}-heading`}
    >
      <h2
        id={`${formId}-heading`}
        className="text-xl font-semibold text-slate-900 dark:text-white"
      >
        Offer general interest
      </h2>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
        Organizers will follow up. Applying does not assign a role or issue a
        pass. An offer applies only when its conditions are met.
      </p>

      {error ? (
        <div
          ref={errorRef}
          tabIndex={-1}
          // Shared ErrorBanner stays text-red-300. This wrapper overrides only this form.
          className="mt-4 outline-none [&_[role=alert]]:text-red-800 dark:[&_[role=alert]]:text-red-200"
        >
          <ErrorBanner error={error} />
        </div>
      ) : null}
      {success ? (
        <div
          ref={successRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          className="mt-4 rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800 outline-none dark:border-green-800 dark:bg-green-950/40 dark:text-green-200"
        >
          {success}
        </div>
      ) : null}

      <form onSubmit={onSubmit} noValidate className="mt-4 space-y-4">
        <div>
          <Label htmlFor={`${formId}-name`}>Name</Label>
          <Input
            id={`${formId}-name`}
            name="name"
            required
            aria-required="true"
            autoComplete="name"
            value={name}
            maxLength={VOLUNTEER_PROGRAM_LIMITS.nameMax}
            onChange={(event) => setName(event.target.value)}
            className={fieldClass}
          />
        </div>
        <div>
          <Label htmlFor={`${formId}-email`}>Email</Label>
          <Input
            id={`${formId}-email`}
            name="email"
            type="email"
            required
            aria-required="true"
            autoComplete="email"
            value={email}
            maxLength={VOLUNTEER_PROGRAM_LIMITS.emailMax}
            onChange={(event) => setEmail(event.target.value)}
            className={fieldClass}
          />
        </div>
        <div>
          <Label htmlFor={`${formId}-phone`}>
            Phone <span className="font-normal text-slate-500">optional</span>
          </Label>
          <Input
            id={`${formId}-phone`}
            name="phone"
            type="tel"
            autoComplete="tel"
            value={phone}
            maxLength={VOLUNTEER_PROGRAM_LIMITS.phoneMax}
            onChange={(event) => setPhone(event.target.value)}
            className={fieldClass}
          />
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Interests
          </legend>
          <p id={`${formId}-interest-note`} className="text-sm text-slate-600 dark:text-slate-300">
            Select any that apply. Selecting an interest does not assign that role.
          </p>
          {interests.map((interest) => (
            <label
              key={interest.id}
              className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100"
            >
              <input
                type="checkbox"
                name="interests"
                value={interest.id}
                checked={selected.includes(interest.id)}
                onChange={() => toggleInterest(interest.id)}
                aria-describedby={`${formId}-interest-note`}
                className="h-5 w-5"
              />
              <span>{interest.label}</span>
            </label>
          ))}
        </fieldset>

        {otherSelected ? (
          <div>
            <Label htmlFor={`${formId}-other`}>How else would you like to help?</Label>
            <Textarea
              id={`${formId}-other`}
              name="otherHelp"
              required
              aria-required="true"
              value={otherHelp}
              maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
              rows={3}
              onChange={(event) => setOtherHelp(event.target.value)}
              className={fieldClass}
            />
          </div>
        ) : null}

        <div>
          <Label htmlFor={`${formId}-availability`}>
            Availability <span className="font-normal text-slate-500">optional</span>
          </Label>
          <Textarea
            id={`${formId}-availability`}
            name="availability"
            value={availability}
            maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
            rows={3}
            onChange={(event) => setAvailability(event.target.value)}
            className={fieldClass}
          />
        </div>
        <div>
          <Label htmlFor={`${formId}-skills`}>
            Skills <span className="font-normal text-slate-500">optional</span>
          </Label>
          <Textarea
            id={`${formId}-skills`}
            name="skills"
            value={skills}
            maxLength={VOLUNTEER_PROGRAM_LIMITS.longTextMax}
            rows={3}
            onChange={(event) => setSkills(event.target.value)}
            className={fieldClass}
          />
        </div>

        {waiverText ? (
          <fieldset className="space-y-3 rounded-md border border-slate-200 p-4 dark:border-slate-600">
            <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-300">
              Waiver version {waiverText.version}
            </legend>
            <p className="whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100">
              {waiverText.text}
            </p>
            <label className="flex min-h-11 items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
              <input
                type="checkbox"
                name="waiverAccepted"
                checked={waiverAccepted}
                onChange={(event) => setWaiverAccepted(event.target.checked)}
                className="h-5 w-5"
              />
              <span>I accept this waiver wording.</span>
            </label>
            <div>
              <Label htmlFor={`${formId}-typed-name`}>Type your name to accept</Label>
              <Input
                id={`${formId}-typed-name`}
                name="typedName"
                autoComplete="name"
                value={typedName}
                maxLength={VOLUNTEER_PROGRAM_LIMITS.typedNameMax}
                onChange={(event) => setTypedName(event.target.value)}
                className={fieldClass}
              />
            </div>
          </fieldset>
        ) : null}

        <Button
          type="submit"
          disabled={pending}
          className="min-h-11 px-6"
        >
          {pending ? 'Submitting…' : 'Submit interest'}
        </Button>
      </form>
    </section>
  );
}
