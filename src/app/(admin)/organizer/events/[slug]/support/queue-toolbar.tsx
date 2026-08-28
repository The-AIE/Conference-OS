/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  deleteSupportViewAction,
  saveSupportViewAction,
} from './actions';
import { SUPPORT_CASE_STATUS_LABELS } from '@/lib/support/status';
import {
  SUPPORT_PRIORITY_FILTERS,
  supportListSearchParams,
  type SupportListState,
} from '@/lib/support/queue-query';

export default function SupportQueueToolbar({
  slug,
  queueFilter,
  statusFilter,
  assigneeFilter,
  tagFilter,
  snoozedFilter,
  priorityFilter,
  slaFilter,
  sortField,
  sortDir,
  members,
  savedViews,
  currentViewId,
}: {
  slug: string;
  queueFilter: string;
  statusFilter: SupportListState['status'];
  assigneeFilter: string;
  tagFilter: string;
  snoozedFilter: SupportListState['snoozed'];
  priorityFilter: SupportListState['priority'];
  slaFilter: SupportListState['sla'];
  sortField: SupportListState['sort'];
  sortDir: SupportListState['dir'];
  members: Array<{ userId: string; email: string; role: string }>;
  savedViews: Array<{ id: string; name: string; shared: boolean }>;
  currentViewId: string | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [viewName, setViewName] = useState('');
  const [shared, setShared] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const hydratedState: SupportListState = {
    queue: queueFilter,
    status: statusFilter,
    assignee: assigneeFilter,
    tag: tagFilter,
    snoozed: snoozedFilter,
    priority: priorityFilter,
    sla: slaFilter,
    sort: sortField,
    dir: sortDir,
  };
  const hydratedFormKey = supportListSearchParams(hydratedState).toString();

  const saveView = () => {
    if (!viewName.trim()) return;
    startTransition(async () => {
      const res = await saveSupportViewAction(slug, {
        name: viewName.trim(),
        filtersJson: {
          queue: queueFilter,
          status: statusFilter,
          assignee: assigneeFilter,
          tag: tagFilter,
          snoozed: snoozedFilter,
          priority: priorityFilter,
          sla: slaFilter,
        },
        sortJson: { field: sortField, dir: sortDir },
        shared,
      });
      setMsg(res.success ? res.message ?? 'Saved' : res.error ?? 'Failed');
      if (res.success) {
        setViewName('');
        router.refresh();
      }
    });
  };

  return (
    <div className="flex w-full flex-col gap-3">
      <form
        key={hydratedFormKey}
        method="get"
        className="flex flex-wrap items-end gap-3"
        role="search"
        aria-label="Filter cases"
      >
        <input type="hidden" name="queue" value={queueFilter} />
        <input type="hidden" name="sort" value={sortField} />
        <input type="hidden" name="dir" value={sortDir} />
        <label className="flex flex-col text-sm text-gray-300">
          Status
          <select
            name="status"
            defaultValue={statusFilter}
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          >
            <option value="open">Open + Pending</option>
            <option value="all">All statuses</option>
            {Object.entries(SUPPORT_CASE_STATUS_LABELS).map(([s, label]) => (
              <option key={s} value={s}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-sm text-gray-300">
          Assignee
          <select
            name="assignee"
            defaultValue={assigneeFilter}
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          >
            <option value="all">Anyone</option>
            <option value="unassigned">Unassigned</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.email} ({m.role})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-sm text-gray-300">
          Tag
          <input
            name="tag"
            defaultValue={tagFilter}
            placeholder="e.g. vip"
            className="mt-1 w-28 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          />
        </label>
        <label className="flex flex-col text-sm text-gray-300">
          Snoozed
          <select
            name="snoozed"
            defaultValue={snoozedFilter}
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          >
            <option value="hide">Hide snoozed</option>
            <option value="only">Snoozed only</option>
            <option value="all">Include snoozed</option>
          </select>
        </label>
        <label className="flex flex-col text-sm text-gray-300">
          Priority
          <select
            name="priority"
            defaultValue={priorityFilter}
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          >
            {SUPPORT_PRIORITY_FILTERS.map((priority) => (
              <option key={priority} value={priority}>
                {priority === 'all'
                  ? 'All priorities'
                  : priority === 'HIGH_OR_URGENT'
                    ? 'HIGH + URGENT'
                    : priority}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-sm text-gray-300">
          SLA
          <select
            name="sla"
            defaultValue={slaFilter}
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          >
            <option value="all">All SLA states</option>
            <option value="breached">Breached</option>
            <option value="not_breached">Not breached</option>
          </select>
        </label>
        <button
          type="submit"
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          Filter
        </button>
      </form>

      <div className="flex flex-wrap items-end gap-2 border-t border-gray-800 pt-3">
        <label className="flex flex-col text-sm text-gray-300">
          Saved views
          <select
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
            value={currentViewId ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              const params = id
                ? new URLSearchParams({ view: id })
                : supportListSearchParams(hydratedState);
              router.push(`/organizer/events/${slug}/support?${params.toString()}`);
            }}
          >
            <option value="">— Current filters —</option>
            {savedViews.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.shared ? ' (shared)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-sm text-gray-300">
          Save as
          <input
            value={viewName}
            onChange={(e) => setViewName(e.target.value)}
            placeholder="View name"
            className="mt-1 w-36 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
          />
        </label>
        <label className="inline-flex items-center gap-1 pb-2 text-xs text-gray-400">
          <input
            type="checkbox"
            checked={shared}
            onChange={(e) => setShared(e.target.checked)}
          />
          Shared
        </label>
        <button
          type="button"
          disabled={isPending || !viewName.trim()}
          onClick={saveView}
          className="rounded-md border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:border-blue-500 disabled:opacity-50"
        >
          Save view
        </button>
        {currentViewId ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              startTransition(async () => {
                await deleteSupportViewAction(slug, currentViewId);
                router.push(`/organizer/events/${slug}/support`);
              })
            }
            className="rounded-md border border-red-900/50 px-3 py-2 text-sm text-red-300 hover:border-red-500 disabled:opacity-50"
          >
            Delete view
          </button>
        ) : null}
        {msg ? <span className="pb-2 text-xs text-gray-400">{msg}</span> : null}
      </div>
    </div>
  );
}
