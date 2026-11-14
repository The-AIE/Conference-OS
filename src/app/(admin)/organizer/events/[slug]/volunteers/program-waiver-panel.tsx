'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { VOLUNTEER_PROGRAM_LIMITS } from '@/lib/volunteer-program-core';
import type { ClientOrganizerVolunteerProgram } from './program-actions';
import {
  approveVolunteerWaiverVersionAction,
  createVolunteerWaiverDraftAction,
  getOrganizerVolunteerProgramAction,
  selectCurrentVolunteerWaiverVersionAction,
} from './program-actions';

const fieldClass = 'mt-1 min-h-11';

function formatWhen(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', { timeZone, timeZoneName: 'short' });
}

export default function ProgramWaiverPanel({
  eventId,
  timeZone,
  program,
  onProgram,
}: {
  eventId: string;
  timeZone: string;
  program: ClientOrganizerVolunteerProgram;
  onProgram: (program: ClientOrganizerVolunteerProgram) => void;
}) {
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [attested, setAttested] = useState<Record<string, boolean>>({});
  const [errorFocus, setErrorFocus] = useState(0);

  // Focus after commit. A microtask beside setState ran before this node
  // existed, and the same message must move focus again.
  useLayoutEffect(() => {
    if (!error || errorFocus === 0) return;
    errorRef.current?.focus();
  }, [error, errorFocus]);

  const fail = (message: string) => {
    setNotice(null);
    setError(message);
    setErrorFocus((current) => current + 1);
  };

  const refresh = () =>
    getOrganizerVolunteerProgramAction(eventId).then((result) => {
      if (!result.ok) {
        fail(result.message);
        return;
      }
      onProgram(result.value);
    });

  const onSaveDraft = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    void createVolunteerWaiverDraftAction(eventId, { text: draft })
      .then((result) => {
        if (!result.ok) {
          fail(result.message);
          return;
        }
        setDraft('');
        setNotice('Saved a new draft. It is not approved and it is not current.');
        return refresh();
      })
      .catch(() => fail('Volunteer interest could not be updated. Please try again.'))
      .finally(() => setPending(false));
  };

  const onApprove = (versionId: string) => {
    if (pending || !attested[versionId]) return;
    setPending(true);
    setError(null);
    void approveVolunteerWaiverVersionAction(eventId, versionId)
      .then((result) => {
        if (!result.ok) {
          fail(result.message);
          return;
        }
        setAttested((current) => ({ ...current, [versionId]: false }));
        setNotice('Approval recorded for the supplied wording. That is not a legal conclusion.');
        return refresh();
      })
      .catch(() => fail('Volunteer interest could not be updated. Please try again.'))
      .finally(() => setPending(false));
  };

  const onSelect = (versionId: string) => {
    if (pending) return;
    setPending(true);
    setError(null);
    void selectCurrentVolunteerWaiverVersionAction(eventId, versionId)
      .then((result) => {
        if (!result.ok) {
          fail(result.message);
          return;
        }
        setNotice('Current waiver version updated. Earlier approved text is unchanged.');
        onProgram(result.value);
      })
      .catch(() => fail('Volunteer interest could not be updated. Please try again.'))
      .finally(() => setPending(false));
  };

  return (
    <section className="space-y-4" aria-labelledby={`${formId}-heading`}>
      <div>
        <h2 id={`${formId}-heading`} className="text-xl font-semibold text-slate-900 dark:text-white">
          Waiver versions
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          Saving text creates a new draft version. It does not approve that
          wording or change the current version. An approved current version
          stays in place while you edit a new draft. Acceptance records on a
          profile are read-only and are not edited here.
        </p>
      </div>

      {error ? (
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <ErrorBanner error={error} />
        </div>
      ) : null}
      {notice ? (
        <div role="status" aria-live="polite" className="text-sm text-slate-700 dark:text-slate-200">
          {notice}
        </div>
      ) : null}

      {program.versions.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">No waiver versions yet.</p>
      ) : (
        <ol className="space-y-4">
          {program.versions.map((version) => {
            const isCurrent = version.id === program.currentWaiverVersionId;
            const approved = Boolean(version.approvedAt);
            return (
              <li
                key={version.id}
                className="space-y-2 rounded-md border border-slate-200 p-3 dark:border-slate-600"
              >
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Version {version.version}
                  {isCurrent ? ' (current)' : ''}
                  {approved ? '' : ' (draft)'}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Created {formatWhen(version.createdAt, timeZone)}
                  {version.approvedAt
                    ? `. Approved ${formatWhen(version.approvedAt, timeZone)}`
                    : '. Not approved'}
                  {version.approvedById ? ` by ${version.approvedById}` : ''}
                </p>
                <p className="whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100">
                  {version.text}
                </p>
                {approved ? null : (
                  <div className="space-y-2">
                    <label className="flex min-h-11 items-start gap-3 text-sm text-slate-800 dark:text-slate-100">
                      <input
                        type="checkbox"
                        className="mt-1 h-5 w-5"
                        checked={attested[version.id] === true}
                        onChange={(event) =>
                          setAttested((current) => ({
                            ...current,
                            [version.id]: event.target.checked,
                          }))
                        }
                      />
                      <span>
                        I attest that I am authorized to approve this supplied
                        wording for this event. This records approval of the
                        supplied wording. It is not a legal conclusion.
                      </span>
                    </label>
                    <Button
                      type="button"
                      className="min-h-11"
                      disabled={pending || attested[version.id] !== true}
                      onClick={() => onApprove(version.id)}
                    >
                      Approve version {version.version}
                    </Button>
                  </div>
                )}
                {approved && !isCurrent ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={pending}
                    onClick={() => onSelect(version.id)}
                  >
                    Make version {version.version} current
                  </Button>
                ) : null}
                {!approved ? (
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    Approve this version before selecting it as current.
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}

      <form onSubmit={onSaveDraft} className="space-y-2">
        <Label htmlFor={`${formId}-draft`}>New waiver draft</Label>
        <Textarea
          id={`${formId}-draft`}
          value={draft}
          maxLength={VOLUNTEER_PROGRAM_LIMITS.waiverTextMax}
          rows={6}
          onChange={(event) => setDraft(event.target.value)}
          className={fieldClass}
        />
        <Button type="submit" className="min-h-11" disabled={pending || draft.trim().length < 1}>
          {pending ? 'Saving…' : 'Save as new draft'}
        </Button>
      </form>
    </section>
  );
}
