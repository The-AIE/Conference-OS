'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import type { VolunteerRosterPage } from '@/lib/volunteer-program-service';
import type { ClientOrganizerVolunteerProgram } from './program-actions';
import InterestRoster from './interest-roster';
import ProgramSettingsForm from './program-settings-form';
import ProgramWaiverPanel from './program-waiver-panel';
import VolunteersManager from './volunteers-manager';

type TabId = 'needs' | 'roster' | 'settings';

const TABS: { id: TabId; label: string }[] = [
  { id: 'needs', label: 'Published needs' },
  { id: 'roster', label: 'Interest roster' },
  { id: 'settings', label: 'Program settings' },
];

export default function VolunteersWorkspace({
  eventId,
  slug,
  eventName,
  timeZone,
  needs,
  demoPreview,
  program,
  roster,
  loadError,
  rosterError,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  timeZone: string;
  needs: ComponentProps<typeof VolunteersManager>['needs'];
  demoPreview: boolean;
  program: ClientOrganizerVolunteerProgram | null;
  roster: VolunteerRosterPage | null;
  loadError: string | null;
  rosterError: string | null;
}) {
  const [tab, setTab] = useState<TabId>('needs');
  const [currentProgram, setCurrentProgram] = useState(program);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const settingsNoticeRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (settingsNotice) settingsNoticeRef.current?.focus();
  }, [settingsNotice]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((item) => item.id === tab);
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next =
      event.key === 'ArrowRight'
        ? TABS[(index + 1) % TABS.length]
        : TABS[(index - 1 + TABS.length) % TABS.length];
    setTab(next.id);
    tabRefs.current[next.id]?.focus();
  };

  const savedInterests = currentProgram?.persisted ? currentProgram.interests : [];
  const savedBenefits = currentProgram?.persisted ? currentProgram.benefits : [];
  const settingsKey = currentProgram
    ? [
        currentProgram.persisted,
        currentProgram.enabled,
        currentProgram.signupOpen,
        currentProgram.waiverRequired,
        currentProgram.deadline ?? '',
        currentProgram.intro,
        currentProgram.eligibility,
        currentProgram.interests
          .map((interest) => `${interest.id}:${interest.label}:${interest.enabled}`)
          .join(','),
        currentProgram.benefits
          .map((benefit) => `${benefit.id}:${benefit.label}:${benefit.enabled}:${benefit.conditions}`)
          .join(','),
      ].join('|')
    : 'empty';

  return (
    <div className="space-y-6 dark text-foreground [color-scheme:dark]">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Volunteers</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Configure general interest and published needs for {eventName}. An
          interest application does not assign a role or issue a pass.
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Volunteer sections"
        className="flex flex-wrap gap-2"
        onKeyDown={onTabKeyDown}
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`volunteer-tab-${item.id}`}
            aria-controls={`volunteer-panel-${item.id}`}
            aria-selected={tab === item.id}
            tabIndex={tab === item.id ? 0 : -1}
            ref={(node) => {
              tabRefs.current[item.id] = node;
            }}
            className="min-h-11 rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-800 dark:border-slate-600 dark:text-slate-100"
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id="volunteer-panel-needs"
        aria-labelledby="volunteer-tab-needs"
        hidden={tab !== 'needs'}
      >
        <VolunteersManager eventId={eventId} slug={slug} eventName={eventName} needs={needs} />
      </div>

      <div
        role="tabpanel"
        id="volunteer-panel-roster"
        aria-labelledby="volunteer-tab-roster"
        hidden={tab !== 'roster'}
      >
        {demoPreview ? (
          <div className="space-y-3">
            <p role="status" className="text-sm text-slate-700 dark:text-slate-200">
              Demo preview does not read this event&apos;s volunteer profiles,
              notes, or waiver text. Nothing below is a record from this event.
            </p>
            <article className="rounded-md border border-dashed border-slate-300 p-3 dark:border-slate-600">
              <h2 className="font-medium text-slate-900 dark:text-white">Sample only</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Alex Example, alex.example@example.test, status Interested.
                This row is not stored and cannot be opened, exported, or changed.
              </p>
            </article>
          </div>
        ) : (
          <InterestRoster
            eventId={eventId}
            slug={slug}
            timeZone={timeZone}
            interests={savedInterests}
            benefits={savedBenefits}
            initialPage={roster}
            initialError={rosterError}
          />
        )}
      </div>

      <div
        role="tabpanel"
        id="volunteer-panel-settings"
        aria-labelledby="volunteer-tab-settings"
        hidden={tab !== 'settings'}
      >
        {demoPreview ? (
          <p role="status" className="text-sm text-slate-700 dark:text-slate-200">
            Program settings are unavailable in demo preview. Enabling a
            program, waiver wording, and roster export stay on the signed-in
            organizer view. This preview is not this event&apos;s configuration.
          </p>
        ) : null}
        {!demoPreview && loadError && !currentProgram ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {loadError}
          </p>
        ) : null}
        {!demoPreview && currentProgram ? (
          <div className="space-y-10">
            {settingsNotice ? (
              <div
                ref={settingsNoticeRef}
                tabIndex={-1}
                role="status"
                aria-live="polite"
                className="rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800 outline-none dark:border-green-800 dark:bg-green-950/40 dark:text-green-200"
              >
                {settingsNotice}
              </div>
            ) : null}
            <ProgramSettingsForm
              key={settingsKey}
              eventId={eventId}
              timeZone={timeZone}
              program={currentProgram}
              onSubmitStart={() => setSettingsNotice(null)}
              onSaved={(value) => {
                setSettingsNotice('Program settings saved.');
                setCurrentProgram(value);
              }}
            />
            <ProgramWaiverPanel
              eventId={eventId}
              timeZone={timeZone}
              program={currentProgram}
              onProgram={setCurrentProgram}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
