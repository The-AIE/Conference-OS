'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import type { SupportCasePriorityName } from '@/lib/support/workflow-config';
import SupportDefaultPrioritySelect from './default-priority-select';
import { MATCH_KINDS, type QueueRow, type RuleRow } from './settings-types';
import {
  createRoutingRuleAction,
  createSupportQueueAction,
  deleteRoutingRuleAction,
  deleteSupportQueueAction,
  ensureDefaultQueuesAction,
  setQueueAutoAckAction,
  setQueueCsatEnabledAction,
  updateRoutingRuleAction,
  updateSupportQueueAction,
} from '../actions';

export default function SupportSettingsClient({
  slug,
  queues,
  rules,
}: {
  slug: string;
  queues: QueueRow[];
  rules: RuleRow[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const [newQueueName, setNewQueueName] = useState('');
  const [newQueueInbound, setNewQueueInbound] = useState('');
  const [newQueueSla, setNewQueueSla] = useState('');
  const [newQueuePriority, setNewQueuePriority] =
    useState<SupportCasePriorityName>('NORMAL');

  const [ruleQueueId, setRuleQueueId] = useState(queues[0]?.id ?? '');
  const [ruleKind, setRuleKind] = useState<string>('TO_ADDRESS');
  const [ruleValue, setRuleValue] = useState('');
  const [rulePriority, setRulePriority] = useState('100');

  const run = (
    fn: () => Promise<{ success: boolean; error?: string; message?: string }>
  ) => {
    setError(null);
    setInfo(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        if (result.message) setInfo(result.message);
        setNewQueueName('');
        setNewQueueInbound('');
        setNewQueueSla('');
        setNewQueuePriority('NORMAL');
        setRuleValue('');
        router.refresh();
      }
    });
  };

  return (
    <div className="space-y-10">
      {error ? (
        <div
          className="rounded-md border border-red-700 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          role="alert"
        >
          {error}
        </div>
      ) : null}
      {info ? (
        <div
          className="rounded-md border border-emerald-700 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-100"
          role="status"
        >
          {info}
        </div>
      ) : null}

      <section
        aria-labelledby="queues-settings-heading"
        className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 id="queues-settings-heading" className="text-lg font-semibold">
            Queues
          </h2>
          <button
            type="button"
            disabled={isPending}
            onClick={() => run(() => ensureDefaultQueuesAction(slug))}
            className="rounded-md border border-gray-600 px-3 py-1.5 text-sm text-gray-200 hover:border-blue-500 disabled:opacity-50"
          >
            Seed defaults
          </button>
        </div>

        {queues.length === 0 ? (
          <p className="text-sm text-gray-400">
            No queues. Seed the defaults (Sponsors, Tickets, Partners, General,
            Speakers) or create one below.
          </p>
        ) : (
          <ul className="space-y-4">
            {queues.map((q) => (
              <li
                key={q.id}
                className="rounded-md border border-gray-800 bg-gray-900/50 p-3"
              >
                <div className="mb-3 space-y-3 border-b border-gray-800 pb-3">
                  <label className="inline-flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={q.csatEnabled}
                      disabled={isPending}
                      onChange={(e) =>
                        run(() =>
                          setQueueCsatEnabledAction(
                            slug,
                            q.slug,
                            e.target.checked,
                          ),
                        )
                      }
                    />
                    CSAT on resolve
                    <FieldHelp
                      fieldKey="support-desk.csatEnabled"
                      label="CSAT on resolve"
                    />
                  </label>
                  <form
                    className="space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const fd = new FormData(e.currentTarget);
                      run(() =>
                        setQueueAutoAckAction(slug, q.slug, {
                          autoAckEnabled: fd.get('autoAckEnabled') === 'on',
                          autoAckTemplate: String(
                            fd.get('autoAckTemplate') ?? '',
                          ),
                        }),
                      );
                    }}
                  >
                    <label className="inline-flex items-center gap-2 text-sm text-gray-300">
                      <input
                        type="checkbox"
                        name="autoAckEnabled"
                        defaultChecked={q.autoAckEnabled}
                        disabled={isPending}
                      />
                      Auto-ack enabled
                      <FieldHelp
                        fieldKey="support-desk.autoAckEnabled"
                        label="Auto-ack enabled"
                      />
                    </label>
                    <label className="flex flex-col text-xs text-gray-400">
                      <span className="inline-flex items-center gap-1">
                        Auto-ack template
                        <FieldHelp
                          fieldKey="support-desk.autoAckTemplate"
                          label="Auto-ack template"
                        />
                      </span>
                      <textarea
                        name="autoAckTemplate"
                        defaultValue={q.autoAckTemplate}
                        rows={4}
                        disabled={isPending}
                        className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 font-mono text-xs text-white"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={isPending}
                      className="rounded-md border border-gray-600 px-3 py-1 text-xs text-gray-200 hover:border-blue-500 disabled:opacity-50"
                    >
                      Save auto-ack
                    </button>
                  </form>
                </div>
                <form
                  className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fd = new FormData(e.currentTarget);
                    run(() =>
                      updateSupportQueueAction(slug, q.id, {
                        name: String(fd.get('name') ?? ''),
                        inboundAddress:
                          String(fd.get('inboundAddress') ?? '').trim() ||
                          null,
                        slaMinutes: (() => {
                          const raw = String(fd.get('slaMinutes') ?? '').trim();
                          if (!raw) return null;
                          const n = Number(raw);
                          return Number.isFinite(n) ? n : null;
                        })(),
                        defaultPriority: String(
                          fd.get('defaultPriority') ?? '',
                        ),
                        isDefault: fd.get('isDefault') === 'on',
                        sortOrder: Number(fd.get('sortOrder') ?? q.sortOrder),
                      })
                    );
                  }}
                >
                  <label className="flex flex-col text-xs text-gray-400">
                    <span className="inline-flex items-center gap-1">
                      Name
                    </span>
                    <input
                      name="name"
                      defaultValue={q.name}
                      required
                      className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                    />
                    <span className="mt-0.5 font-mono text-[10px] text-gray-600">
                      {q.slug}
                      {q.isDefault ? ' · default' : ''} · {q.caseCount} case(s)
                    </span>
                  </label>
                  <label className="flex flex-col text-xs text-gray-400">
                    <span className="inline-flex items-center gap-1">
                      Inbound address
                    </span>
                    <input
                      name="inboundAddress"
                      defaultValue={q.inboundAddress ?? ''}
                      placeholder="queue@support.example.com"
                      className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                    />
                  </label>
                  <label className="flex flex-col text-xs text-gray-400">
                    <span className="inline-flex items-center gap-1">
                      SLA minutes
                      <FieldHelp fieldKey="support-desk.slaMinutes" />
                    </span>
                    <input
                      name="slaMinutes"
                      type="number"
                      min={0}
                      defaultValue={q.slaMinutes ?? ''}
                      aria-describedby={fieldHelpDescribedById(
                        'support-desk.slaMinutes'
                      )}
                      className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                    />
                  </label>
                  <SupportDefaultPrioritySelect
                    name="defaultPriority"
                    priority={q.defaultPriority}
                    disabled={isPending}
                    ariaLabel={`Default priority for ${q.name}`}
                    description="Future cases only; existing priorities stay unchanged."
                  />
                  <div className="flex flex-col gap-2 text-xs text-gray-400">
                    <label className="inline-flex items-center gap-2">
                      Sort
                      <input
                        name="sortOrder"
                        type="number"
                        defaultValue={q.sortOrder}
                        className="w-20 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                      />
                    </label>
                    <label className="inline-flex items-center gap-2">
                      <input
                        name="isDefault"
                        type="checkbox"
                        defaultChecked={q.isDefault}
                        className="rounded border-gray-600"
                      />
                      Default fallback
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="submit"
                        disabled={isPending}
                        className="rounded-md bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        disabled={isPending || q.isDefault || q.caseCount > 0}
                        title={
                          q.isDefault
                            ? 'Cannot delete default queue'
                            : q.caseCount > 0
                              ? 'Move cases first'
                              : 'Delete queue'
                        }
                        onClick={() =>
                          run(() => deleteSupportQueueAction(slug, q.id))
                        }
                        className="rounded-md border border-red-800 px-3 py-1.5 text-sm text-red-200 hover:border-red-500 disabled:opacity-40"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </form>
              </li>
            ))}
          </ul>
        )}

        <form
          className="mt-6 grid gap-3 border-t border-gray-800 pt-4 sm:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            run(() =>
              createSupportQueueAction(slug, {
                name: newQueueName,
                inboundAddress: newQueueInbound || null,
                slaMinutes: newQueueSla ? Number(newQueueSla) : null,
                defaultPriority: newQueuePriority,
              })
            );
          }}
        >
          <h3 className="sm:col-span-5 text-sm font-medium text-gray-300">
            Add queue
          </h3>
          <label className="flex flex-col text-xs text-gray-400">
            Name
            <input
              value={newQueueName}
              onChange={(e) => setNewQueueName(e.target.value)}
              required
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="flex flex-col text-xs text-gray-400">
            Inbound address
            <input
              value={newQueueInbound}
              onChange={(e) => setNewQueueInbound(e.target.value)}
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="flex flex-col text-xs text-gray-400">
            <span className="inline-flex items-center gap-1">
              SLA minutes
              <FieldHelp fieldKey="support-desk.slaMinutes" />
            </span>
            <input
              type="number"
              min={0}
              value={newQueueSla}
              onChange={(e) => setNewQueueSla(e.target.value)}
              aria-describedby={fieldHelpDescribedById(
                'support-desk.slaMinutes'
              )}
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <SupportDefaultPrioritySelect
            priority={newQueuePriority}
            disabled={isPending}
            ariaLabel="Default priority for new queue"
            description="Initial priority for future cases."
            onPriorityChange={setNewQueuePriority}
          />
          <div className="flex items-end">
            <button
              type="submit"
              disabled={isPending || !newQueueName.trim()}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Create queue
            </button>
          </div>
        </form>
      </section>

      <section
        aria-labelledby="routing-heading"
        className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      >
        <h2 id="routing-heading" className="text-lg font-semibold">
          Routing rules
        </h2>
        <p className="mt-1 text-sm text-gray-400">
          Evaluated in ascending priority (lower number wins). First match sends
          new cases to that queue; unmatched mail falls through to the default
          queue.
        </p>

        {rules.length === 0 ? (
          <p className="mt-4 text-sm text-gray-500">
            No routing rules yet. Without rules, inbound address match and the
            General default queue still apply.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="text-gray-400">
                <tr>
                  <th className="px-2 py-2 font-medium">Priority</th>
                  <th className="px-2 py-2 font-medium">Match</th>
                  <th className="px-2 py-2 font-medium">Value</th>
                  <th className="px-2 py-2 font-medium">Queue</th>
                  <th className="px-2 py-2 font-medium">On</th>
                  <th className="px-2 py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td className="px-2 py-2">
                      <input
                        type="number"
                        defaultValue={r.priority}
                        disabled={isPending}
                        className="w-20 rounded border border-gray-600 bg-gray-950 px-2 py-1 text-white"
                        aria-label={`Priority for rule ${r.id}`}
                        onBlur={(e) => {
                          const n = Number(e.target.value);
                          if (!Number.isFinite(n) || n === r.priority) return;
                          run(() =>
                            updateRoutingRuleAction(slug, r.id, {
                              priority: n,
                            })
                          );
                        }}
                      />
                    </td>
                    <td className="px-2 py-2 text-gray-300">
                      {MATCH_KINDS.find((k) => k.value === r.matchKind)
                        ?.label ?? r.matchKind}
                    </td>
                    <td className="px-2 py-2 font-mono text-xs text-gray-200">
                      {r.matchValue}
                    </td>
                    <td className="px-2 py-2 text-gray-300">{r.queueName}</td>
                    <td className="px-2 py-2">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        disabled={isPending}
                        aria-label={`Enable rule ${r.matchValue}`}
                        onChange={(e) =>
                          run(() =>
                            updateRoutingRuleAction(slug, r.id, {
                              enabled: e.target.checked,
                            })
                          )
                        }
                      />
                    </td>
                    <td className="px-2 py-2">
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() =>
                          run(() => deleteRoutingRuleAction(slug, r.id))
                        }
                        className="text-sm text-red-300 hover:text-red-200 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form
          className="mt-6 grid gap-3 border-t border-gray-800 pt-4 sm:grid-cols-2 lg:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ruleQueueId) {
              setError('Create a queue first.');
              return;
            }
            run(() =>
              createRoutingRuleAction(slug, {
                queueId: ruleQueueId,
                matchKind: ruleKind,
                matchValue: ruleValue,
                priority: Number(rulePriority) || 100,
              })
            );
          }}
        >
          <h3 className="sm:col-span-2 lg:col-span-5 text-sm font-medium text-gray-300">
            Add routing rule
          </h3>
          <label className="flex flex-col text-xs text-gray-400">
            <span className="inline-flex items-center gap-1">
              Match kind
              <FieldHelp fieldKey="support-desk.matchKind" />
            </span>
            <select
              value={ruleKind}
              onChange={(e) => setRuleKind(e.target.value)}
              aria-describedby={fieldHelpDescribedById(
                'support-desk.matchKind'
              )}
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            >
              {MATCH_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-xs text-gray-400">
            Match value
            <input
              value={ruleValue}
              onChange={(e) => setRuleValue(e.target.value)}
              required
              placeholder="sponsors@… or example.com"
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="flex flex-col text-xs text-gray-400">
            Queue
            <select
              value={ruleQueueId}
              onChange={(e) => setRuleQueueId(e.target.value)}
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            >
              {queues.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-xs text-gray-400">
            <span className="inline-flex items-center gap-1">
              Priority
              <FieldHelp fieldKey="support-desk.routingPriority" />
            </span>
            <input
              type="number"
              min={0}
              value={rulePriority}
              onChange={(e) => setRulePriority(e.target.value)}
              aria-describedby={fieldHelpDescribedById(
                'support-desk.routingPriority'
              )}
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={isPending || !ruleValue.trim() || queues.length === 0}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Add rule
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
