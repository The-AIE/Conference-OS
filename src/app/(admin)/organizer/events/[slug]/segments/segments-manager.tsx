/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Filter,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  MAX_SEGMENT_NAME_LENGTH,
  REGISTRATION_STATUSES,
  SEGMENT_FIELD_LABELS,
  SEGMENT_FIELD_SPECS,
  SEGMENT_FIELDS,
  SEGMENT_OP_LABELS,
  type SegmentComparisonOp,
  type SegmentCondition,
  type SegmentField,
  type SegmentGroup,
} from '@/lib/segments';
import {
  createSegmentAction,
  deleteSegmentAction,
  previewSegmentCountAction,
  pushSegmentToCrmAction,
  updateSegmentAction,
} from './actions';

export type SegmentRow = {
  id: string;
  name: string;
  definition: unknown;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

type TicketTypeOption = { id: string; name: string };

type DraftCondition = {
  key: string;
  field: SegmentField;
  op: SegmentComparisonOp;
  value: string;
  /** Comma-separated for in / not_in */
  listValue: string;
};

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

function newKey() {
  return `c_${Math.random().toString(36).slice(2, 10)}`;
}

function defaultOpFor(field: SegmentField): SegmentComparisonOp {
  const ops = SEGMENT_FIELD_SPECS[field].ops;
  return (ops[0] ?? 'eq') as SegmentComparisonOp;
}

function emptyCondition(): DraftCondition {
  return {
    key: newKey(),
    field: 'status',
    op: 'eq',
    value: 'CONFIRMED',
    listValue: '',
  };
}

function definitionToDrafts(definition: unknown): {
  groupOp: 'and' | 'or';
  conditions: DraftCondition[];
} {
  if (
    definition &&
    typeof definition === 'object' &&
    !Array.isArray(definition) &&
    'op' in definition &&
    ((definition as SegmentGroup).op === 'and' ||
      (definition as SegmentGroup).op === 'or') &&
    Array.isArray((definition as SegmentGroup).conditions)
  ) {
    const group = definition as SegmentGroup;
    const conditions: DraftCondition[] = [];
    for (const node of group.conditions) {
      if (
        node &&
        typeof node === 'object' &&
        'field' in node &&
        'op' in node &&
        typeof (node as SegmentCondition).field === 'string'
      ) {
        const c = node as SegmentCondition;
        const field = (SEGMENT_FIELDS.includes(c.field as SegmentField)
          ? c.field
          : 'status') as SegmentField;
        const op = c.op as SegmentComparisonOp;
        const isList = op === 'in' || op === 'not_in';
        conditions.push({
          key: newKey(),
          field,
          op,
          value: isList
            ? ''
            : c.value == null
              ? ''
              : typeof c.value === 'boolean'
                ? c.value
                  ? 'true'
                  : 'false'
                : c.value instanceof Date
                  ? c.value.toISOString()
                  : String(c.value),
          listValue: isList && Array.isArray(c.value) ? c.value.join(', ') : '',
        });
      }
    }
    if (conditions.length > 0) {
      return { groupOp: group.op, conditions };
    }
  }
  return { groupOp: 'and', conditions: [emptyCondition()] };
}

function draftsToDefinition(
  groupOp: 'and' | 'or',
  conditions: DraftCondition[]
): SegmentGroup {
  const nodes: SegmentCondition[] = conditions.map((c) => {
    const op = c.op;
    if (op === 'is_null' || op === 'is_not_null') {
      return { field: c.field, op };
    }
    if (op === 'in' || op === 'not_in') {
      const list = c.listValue
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return { field: c.field, op, value: list };
    }
    const spec = SEGMENT_FIELD_SPECS[c.field];
    let value: unknown = c.value;
    if (spec.type === 'boolean') {
      value = c.value === 'true';
    }
    return { field: c.field, op, value };
  });
  return { op: groupOp, conditions: nodes };
}

function formatDefinitionSummary(definition: unknown): string {
  try {
    const { groupOp, conditions } = definitionToDrafts(definition);
    if (conditions.length === 0) return '—';
    const parts = conditions.map((c) => {
      const label = SEGMENT_FIELD_LABELS[c.field] ?? c.field;
      const opLabel = SEGMENT_OP_LABELS[c.op] ?? c.op;
      if (c.op === 'is_null' || c.op === 'is_not_null') {
        return `${label} ${opLabel}`;
      }
      if (c.op === 'in' || c.op === 'not_in') {
        return `${label} ${opLabel} [${c.listValue}]`;
      }
      return `${label} ${opLabel} ${c.value}`;
    });
    return parts.join(groupOp === 'and' ? ' AND ' : ' OR ');
  } catch {
    return '—';
  }
}

export default function SegmentsManager({
  eventId,
  slug,
  eventName,
  segments,
  ticketTypes,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  segments: SegmentRow[];
  ticketTypes: TicketTypeOption[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [groupOp, setGroupOp] = useState<'and' | 'or'>('and');
  const [conditions, setConditions] = useState<DraftCondition[]>([
    emptyCondition(),
  ]);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const [pushNote, setPushNote] = useState<string | null>(null);
  const [pushingId, setPushingId] = useState<string | null>(null);

  const ticketTypeMap = useMemo(
    () => new Map(ticketTypes.map((t) => [t.id, t.name])),
    [ticketTypes]
  );

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setGroupOp('and');
    setConditions([emptyCondition()]);
    setPreviewCount(null);
    setPreviewNote(null);
    setError(null);
    setEditorOpen(true);
  };

  const openEdit = (segment: SegmentRow) => {
    const draft = definitionToDrafts(segment.definition);
    setEditingId(segment.id);
    setName(segment.name);
    setGroupOp(draft.groupOp);
    setConditions(draft.conditions);
    setPreviewCount(null);
    setPreviewNote(null);
    setError(null);
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
    setPreviewCount(null);
    setPreviewNote(null);
  };

  const updateCondition = (key: string, patch: Partial<DraftCondition>) => {
    setConditions((prev) =>
      prev.map((c) => {
        if (c.key !== key) return c;
        const next = { ...c, ...patch };
        if (patch.field && patch.field !== c.field) {
          next.op = defaultOpFor(patch.field);
          next.value = '';
          next.listValue = '';
          if (patch.field === 'status') next.value = 'CONFIRMED';
          if (SEGMENT_FIELD_SPECS[patch.field].type === 'boolean') {
            next.value = 'true';
          }
        }
        return next;
      })
    );
    setPreviewCount(null);
  };

  const addCondition = () => {
    setConditions((prev) => [...prev, emptyCondition()]);
    setPreviewCount(null);
  };

  const removeCondition = (key: string) => {
    setConditions((prev) =>
      prev.length <= 1 ? prev : prev.filter((c) => c.key !== key)
    );
    setPreviewCount(null);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const definition = draftsToDefinition(groupOp, conditions);
    startTransition(async () => {
      const result = editingId
        ? await updateSegmentAction(slug, editingId, { name, definition })
        : await createSegmentAction(slug, eventId, { name, definition });
      if (!result.success) {
        setError(result.error || 'Failed to save segment');
        return;
      }
      closeEditor();
      router.refresh();
    });
  };

  const preview = () => {
    setError(null);
    setPreviewNote(null);
    const definition = draftsToDefinition(groupOp, conditions);
    startTransition(async () => {
      const result = await previewSegmentCountAction(slug, eventId, definition);
      if (!result.success) {
        setError(result.error || 'Failed to preview count');
        setPreviewCount(null);
        return;
      }
      setPreviewCount(result.count ?? 0);
      setPreviewNote(
        `${result.count ?? 0} registration${result.count === 1 ? '' : 's'} match`
      );
    });
  };

  const remove = (segment: SegmentRow) => {
    if (!window.confirm(`Delete segment "${segment.name}"?`)) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteSegmentAction(slug, segment.id);
      if (!result.success) {
        setError(result.error || 'Failed to delete segment');
      } else {
        if (editingId === segment.id) closeEditor();
        router.refresh();
      }
    });
  };

  const pushToCrm = (segment: SegmentRow) => {
    if (
      !window.confirm(
        `Push current membership of "${segment.name}" to CRM (Monday.com)? This uses who matches the filter right now.`
      )
    ) {
      return;
    }
    setError(null);
    setPushNote(null);
    setPushingId(segment.id);
    startTransition(async () => {
      try {
        const outcome = await pushSegmentToCrmAction(slug, segment.id);
        if (!outcome.success) {
          setError(outcome.error || 'Failed to push segment to CRM');
          return;
        }
        const r = outcome.result;
        const n = outcome.membershipCount ?? r?.total ?? 0;
        if (n === 0) {
          setPushNote(
            `"${outcome.segmentName ?? segment.name}" has no matching registrations right now — nothing to push.`
          );
          return;
        }
        const parts = [
          `Pushed "${outcome.segmentName ?? segment.name}": ${r?.synced ?? 0} synced`,
          `${r?.skipped ?? 0} skipped`,
          `${r?.failed ?? 0} failed`,
          `(${n} in segment)`,
        ];
        if (r?.errors?.length) {
          const sample = r.errors
            .slice(0, 3)
            .map((e) => `${e.recordId}: ${e.error}`)
            .join('; ');
          parts.push(`Errors: ${sample}${r.errors.length > 3 ? '…' : ''}`);
        }
        setPushNote(parts.join(' · '));
        router.refresh();
      } finally {
        setPushingId(null);
      }
    });
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Filter className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Saved segments
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Reusable attendee filters for {eventName}. Definitions compile to a
            safe Prisma query (never raw SQL). Push current membership to the
            configured CRM (Monday.com) when ready.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-4 w-4" aria-hidden={true} />
          New segment
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {pushNote && (
        <div
          role="status"
          className="flex items-center justify-between rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3 text-sm text-blue-200"
        >
          <span>{pushNote}</span>
          <button
            type="button"
            onClick={() => setPushNote(null)}
            aria-label="Dismiss push status"
          >
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {editorOpen && (
        <form
          onSubmit={save}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4 max-w-3xl"
          aria-label={editingId ? 'Edit segment' : 'Create segment'}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">
              {editingId ? 'Edit segment' : 'New segment'}
            </h2>
            <button
              type="button"
              onClick={closeEditor}
              className="rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-gray-200"
              aria-label="Close editor"
            >
              <X className="h-4 w-4" aria-hidden={true} />
            </button>
          </div>

          <label className="block text-xs text-gray-400">
            Name *
            <input
              required
              maxLength={MAX_SEGMENT_NAME_LENGTH}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={fieldClass}
              placeholder="e.g. Checked-in VIP scholarship recipients"
              autoFocus
            />
          </label>

          <fieldset className="space-y-2">
            <legend className="text-xs text-gray-400">Match mode</legend>
            <div className="flex gap-4 text-sm text-gray-200">
              <label className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="groupOp"
                  checked={groupOp === 'and'}
                  onChange={() => {
                    setGroupOp('and');
                    setPreviewCount(null);
                  }}
                />
                Match all conditions (AND)
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="groupOp"
                  checked={groupOp === 'or'}
                  onChange={() => {
                    setGroupOp('or');
                    setPreviewCount(null);
                  }}
                />
                Match any condition (OR)
              </label>
            </div>
          </fieldset>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-gray-300">Conditions</h3>
              <button
                type="button"
                onClick={addCondition}
                className="text-xs text-blue-400 hover:text-blue-300"
              >
                + Add condition
              </button>
            </div>

            {conditions.map((c) => {
              const spec = SEGMENT_FIELD_SPECS[c.field];
              const ops = spec.ops as readonly SegmentComparisonOp[];
              const needsValue = c.op !== 'is_null' && c.op !== 'is_not_null';
              const isList = c.op === 'in' || c.op === 'not_in';

              return (
                <div
                  key={c.key}
                  className="grid gap-2 rounded-lg border border-gray-700 bg-gray-900/50 p-3 sm:grid-cols-[1fr_1fr_1.4fr_auto]"
                >
                  <label className="block text-xs text-gray-400">
                    Field
                    <select
                      value={c.field}
                      onChange={(e) =>
                        updateCondition(c.key, {
                          field: e.target.value as SegmentField,
                        })
                      }
                      className={fieldClass}
                    >
                      {SEGMENT_FIELDS.map((f) => (
                        <option key={f} value={f}>
                          {SEGMENT_FIELD_LABELS[f]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block text-xs text-gray-400">
                    Operator
                    <select
                      value={c.op}
                      onChange={(e) =>
                        updateCondition(c.key, {
                          op: e.target.value as SegmentComparisonOp,
                        })
                      }
                      className={fieldClass}
                    >
                      {ops.map((op) => (
                        <option key={op} value={op}>
                          {SEGMENT_OP_LABELS[op]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div>
                    {needsValue ? (
                      isList ? (
                        <label className="block text-xs text-gray-400">
                          Values (comma-separated)
                          <input
                            value={c.listValue}
                            onChange={(e) =>
                              updateCondition(c.key, {
                                listValue: e.target.value,
                              })
                            }
                            className={fieldClass}
                            placeholder={
                              c.field === 'status'
                                ? 'CONFIRMED, CHECKED_IN'
                                : 'value1, value2'
                            }
                          />
                        </label>
                      ) : c.field === 'status' ? (
                        <label className="block text-xs text-gray-400">
                          Value
                          <select
                            value={c.value}
                            onChange={(e) =>
                              updateCondition(c.key, { value: e.target.value })
                            }
                            className={fieldClass}
                          >
                            {REGISTRATION_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : c.field === 'ticketTypeId' ? (
                        <label className="block text-xs text-gray-400">
                          Ticket type
                          <select
                            value={c.value}
                            onChange={(e) =>
                              updateCondition(c.key, { value: e.target.value })
                            }
                            className={fieldClass}
                          >
                            <option value="">Select…</option>
                            {ticketTypes.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : spec.type === 'boolean' ? (
                        <label className="block text-xs text-gray-400">
                          Value
                          <select
                            value={c.value}
                            onChange={(e) =>
                              updateCondition(c.key, { value: e.target.value })
                            }
                            className={fieldClass}
                          >
                            <option value="true">Yes</option>
                            <option value="false">No</option>
                          </select>
                        </label>
                      ) : spec.type === 'datetime' ? (
                        <label className="block text-xs text-gray-400">
                          Date (ISO)
                          <input
                            type="datetime-local"
                            value={
                              c.value
                                ? (() => {
                                    try {
                                      const d = new Date(c.value);
                                      if (Number.isNaN(d.getTime())) return '';
                                      return d.toISOString().slice(0, 16);
                                    } catch {
                                      return '';
                                    }
                                  })()
                                : ''
                            }
                            onChange={(e) => {
                              const v = e.target.value;
                              updateCondition(c.key, {
                                value: v
                                  ? new Date(v).toISOString()
                                  : '',
                              });
                            }}
                            className={fieldClass}
                          />
                        </label>
                      ) : (
                        <label className="block text-xs text-gray-400">
                          Value
                          <input
                            value={c.value}
                            onChange={(e) =>
                              updateCondition(c.key, { value: e.target.value })
                            }
                            className={fieldClass}
                          />
                        </label>
                      )
                    ) : (
                      <p className="mt-6 text-xs text-gray-500">No value needed</p>
                    )}
                  </div>

                  <div className="flex items-end justify-end">
                    <button
                      type="button"
                      onClick={() => removeCondition(c.key)}
                      disabled={conditions.length <= 1}
                      className="rounded px-2 py-2 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-40"
                      aria-label="Remove condition"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden={true} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={preview}
              disabled={isPending}
              className="inline-flex items-center gap-2 rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-100 hover:bg-gray-600 disabled:opacity-50"
            >
              <Users className="h-4 w-4" aria-hidden={true} />
              Preview count
            </button>
            {previewNote && (
              <span
                className="text-sm text-blue-300 tabular-nums"
                aria-live="polite"
              >
                {previewNote}
                {previewCount != null && ticketTypeMap.size === 0
                  ? ''
                  : ''}
              </span>
            )}
            <div className="flex-1" />
            <button
              type="button"
              onClick={closeEditor}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isPending || !name.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {editingId ? 'Save changes' : 'Create segment'}
            </button>
          </div>
        </form>
      )}

      {segments.length === 0 && !editorOpen ? (
        <div className="rounded-xl border border-dashed border-gray-700 bg-gray-900/40 px-6 py-12 text-center">
          <p className="text-gray-300 font-medium">No saved segments yet</p>
          <p className="text-sm text-gray-500 mt-1">
            Build a filter from allowlisted registration fields, preview the
            match count, and save it for messaging or reports.
          </p>
        </div>
      ) : segments.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-700">
          <table className="min-w-full text-sm text-left">
            <thead className="bg-gray-800/80 text-gray-400 text-xs uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Filter</th>
                <th className="px-4 py-3 font-medium">Updated</th>
                <th className="px-4 py-3 font-medium sr-only">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {segments.map((segment) => (
                <tr
                  key={segment.id}
                  className="bg-gray-900/40 hover:bg-gray-800/40"
                >
                  <td className="px-4 py-3 font-medium text-gray-100">
                    {segment.name}
                  </td>
                  <td className="px-4 py-3 text-gray-400 max-w-md truncate">
                    {formatDefinitionSummary(segment.definition)}
                  </td>
                  <td className="px-4 py-3 text-gray-400 tabular-nums whitespace-nowrap">
                    {new Date(segment.updatedAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => pushToCrm(segment)}
                      disabled={isPending || pushingId === segment.id}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50"
                      aria-label={`Push ${segment.name} to CRM`}
                    >
                      <Share2 className="h-3.5 w-3.5" aria-hidden={true} />
                      {pushingId === segment.id ? 'Pushing…' : 'Push to CRM'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(segment)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-blue-300 hover:bg-blue-500/10 disabled:opacity-50"
                      aria-label={`Edit ${segment.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden={true} />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(segment)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                      aria-label={`Delete ${segment.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden={true} />
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
