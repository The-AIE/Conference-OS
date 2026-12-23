'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorBanner } from '@/components/ui/error-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  VOLUNTEER_PROFILE_STATUSES,
  VOLUNTEER_PROGRAM_LIMITS,
  type VolunteerBenefitOption,
  type VolunteerInterestOption,
  type VolunteerProfileStatusValue,
} from '@/lib/volunteer-program-core';
import type { VolunteerRosterPage } from '@/lib/volunteer-program-service';
import {
  exportVolunteerRosterAction,
  listVolunteerRosterAction,
} from './program-actions';
import VolunteerProfilePanel, {
  type VolunteerProfileStatusUpdate,
} from './volunteer-profile-panel';

const fieldClass = 'mt-1 min-h-11';

const STATUS_LABELS: Record<VolunteerProfileStatusValue, string> = {
  INTERESTED: 'Interested',
  CONTACTED: 'Contacted',
  APPROVED: 'Approved',
  DECLINED: 'Declined',
  WITHDRAWN: 'Withdrawn',
};

function filtersOf(input: {
  search: string;
  status: string;
  interestId: string;
  page: number;
  pageSize: number;
  includePage: boolean;
}): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  const search = input.search.trim();
  if (search) query.search = search;
  if (input.status) query.status = input.status;
  if (input.interestId) query.interestId = input.interestId;
  if (input.includePage) {
    query.page = input.page;
    query.pageSize = input.pageSize;
  }
  return query;
}

export default function InterestRoster({
  eventId,
  slug,
  timeZone,
  interests,
  benefits,
  initialPage,
  initialError,
}: {
  eventId: string;
  slug: string;
  timeZone: string;
  interests: VolunteerInterestOption[];
  benefits: VolunteerBenefitOption[];
  initialPage: VolunteerRosterPage | null;
  initialError: string | null;
}) {
  const formId = useId();
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [status, setStatus] = useState('');
  const [interestId, setInterestId] = useState('');
  const [page, setPage] = useState(initialPage?.page ?? 1);
  const [pageSize, setPageSize] = useState(
    initialPage?.pageSize ?? VOLUNTEER_PROGRAM_LIMITS.rosterPageSize,
  );
  const [roster, setRoster] = useState<VolunteerRosterPage | null>(initialPage);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = (next: {
    search: string;
    status: string;
    interestId: string;
    page: number;
    pageSize: number;
  }) => {
    setLoading(true);
    setError(null);
    void listVolunteerRosterAction(
      eventId,
      filtersOf({ ...next, includePage: true }),
    )
      .then((result) => {
        if (!result.ok) {
          setError(result.message);
          return;
        }
        setRoster(result.value);
        setPage(result.value.page);
        setPageSize(result.value.pageSize);
      })
      .catch(() => setError('The interest roster could not be loaded.'))
      .finally(() => setLoading(false));
  };

  const applyFilters = (patch: Partial<{ status: string; interestId: string; pageSize: number }>) => {
    const next = {
      search: appliedSearch,
      status,
      interestId,
      page: 1,
      pageSize,
      ...patch,
    };
    if (patch.status !== undefined) setStatus(patch.status);
    if (patch.interestId !== undefined) setInterestId(patch.interestId);
    if (patch.pageSize !== undefined) setPageSize(patch.pageSize);
    setPage(1);
    load(next);
  };

  const onSearch = () => {
    setAppliedSearch(search.trim());
    setPage(1);
    load({
      search: search.trim(),
      status,
      interestId,
      page: 1,
      pageSize,
    });
  };

  const onExport = () => {
    setError(null);
    void exportVolunteerRosterAction(
      eventId,
      filtersOf({
        search: appliedSearch,
        status,
        interestId,
        page,
        pageSize,
        includePage: false,
      }),
    )
      .then((result) => {
        if (!result.ok) {
          setError(result.message);
          return;
        }
        const blob = new Blob([result.value.csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `volunteer-interest-${slug}.csv`;
        link.click();
        URL.revokeObjectURL(url);
      })
      .catch(() => setError('The interest roster could not be exported.'));
  };

  const total = roster?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const labelFor = (id: string) => interests.find((interest) => interest.id === id)?.label ?? id;
  const onStatusUpdated = (update: VolunteerProfileStatusUpdate) => {
    setRoster((current) => {
      if (!current) return current;
      return {
        ...current,
        profiles: current.profiles.map((profile) => {
          if (profile.id !== update.id || profile.eventId !== update.eventId) return profile;
          return {
            ...profile,
            status: update.status,
            ...(update.statusUpdatedAt !== undefined
              ? { statusUpdatedAt: update.statusUpdatedAt }
              : {}),
            ...(update.statusUpdatedById !== undefined
              ? { statusUpdatedById: update.statusUpdatedById }
              : {}),
            ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
          };
        }),
      };
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold text-slate-900 dark:text-white">Interest roster</h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          Profiles from the general interest form. Export uses the filters
          you have applied. The file leaves out internal notes and waiver
          text. More than {VOLUNTEER_PROGRAM_LIMITS.exportMax} rows is refused
          instead of a partial file.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${formId}-search`}>Search name or email</Label>
          <Input
            id={`${formId}-search`}
            value={search}
            maxLength={VOLUNTEER_PROGRAM_LIMITS.searchMax}
            onChange={(event) => setSearch(event.target.value)}
            className={fieldClass}
          />
        </div>
        <div className="flex items-end">
          <Button type="button" className="min-h-11" onClick={onSearch}>
            Search roster
          </Button>
        </div>
        <div>
          <Label htmlFor={`${formId}-status`}>Roster status</Label>
          <select
            id={`${formId}-status`}
            className={`${fieldClass} w-full rounded-lg border border-input bg-transparent px-2.5`}
            value={status}
            onChange={(event) => applyFilters({ status: event.target.value })}
          >
            <option value="">All statuses</option>
            {VOLUNTEER_PROFILE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`${formId}-interest`}>Roster interest</Label>
          <select
            id={`${formId}-interest`}
            className={`${fieldClass} w-full rounded-lg border border-input bg-transparent px-2.5`}
            value={interestId}
            onChange={(event) => applyFilters({ interestId: event.target.value })}
          >
            <option value="">All interests</option>
            {interests.map((interest) => (
              <option key={interest.id} value={interest.id}>
                {interest.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`${formId}-page-size`}>Rows per page</Label>
          <select
            id={`${formId}-page-size`}
            className={`${fieldClass} w-full rounded-lg border border-input bg-transparent px-2.5`}
            value={String(pageSize)}
            onChange={(event) => applyFilters({ pageSize: Number(event.target.value) })}
          >
            <option value="50">50</option>
            <option value="100">100</option>
          </select>
        </div>
        <div className="flex items-end">
          <Button type="button" variant="outline" className="min-h-11" onClick={onExport}>
            Export filtered roster
          </Button>
        </div>
      </div>

      {loading ? (
        <p role="status" aria-live="polite">
          Loading the interest roster.
        </p>
      ) : null}
      {error ? <ErrorBanner error={error} /> : null}

      {roster && roster.profiles.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">
          No volunteer interest profiles match these filters.
        </p>
      ) : null}

      <ul className="space-y-3">
        {roster?.profiles.map((profile) => (
          <li
            key={profile.id}
            className="rounded-md border border-slate-200 p-3 dark:border-slate-600"
          >
            <h3 className="break-words font-medium text-slate-900 dark:text-white">
              {profile.name}
            </h3>
            <p className="break-all text-sm text-slate-700 dark:text-slate-200">{profile.email}</p>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {STATUS_LABELS[profile.status]}. Interests:{' '}
              {profile.interests.map((id) => labelFor(id)).join(', ') || 'None'}
            </p>
            <Button
              type="button"
              variant="outline"
              className="mt-2 min-h-11"
              onClick={() => setOpenId(profile.id)}
            >
              Open profile for {profile.name}
            </Button>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={loading || page <= 1}
          onClick={() => {
            const nextPage = page - 1;
            setPage(nextPage);
            load({ search: appliedSearch, status, interestId, page: nextPage, pageSize });
          }}
        >
          Previous page
        </Button>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Page {page} of {pageCount}
        </p>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={loading || page >= pageCount}
          onClick={() => {
            const nextPage = page + 1;
            setPage(nextPage);
            load({ search: appliedSearch, status, interestId, page: nextPage, pageSize });
          }}
        >
          Next page
        </Button>
      </div>

      {openId ? (
        <VolunteerProfilePanel
          key={openId}
          eventId={eventId}
          profileId={openId}
          interests={interests}
          benefits={benefits}
          timeZone={timeZone}
          onStatusUpdated={onStatusUpdated}
          onClose={() => {
            setOpenId(null);
            load({
              search: appliedSearch,
              status,
              interestId,
              page,
              pageSize,
            });
          }}
        />
      ) : null}
    </div>
  );
}
