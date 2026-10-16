/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Filter,
  Pencil,
  Plus,
  Save,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { ErrorBanner } from '@/components/ui/error-banner';
import {
  MAX_SEGMENT_NAME_LENGTH,
  REGISTRATION_STATUSES,
  SEGMENT_FIELD_LABELS,
  SEGMENT_FIELD_SPECS,
  SEGMENT_FIELDS,
  SEGMENT_MATCH_PAGE_SIZE,
  SEGMENT_OP_LABELS,
  type SegmentComparisonOp,
  type SegmentCondition,
  type SegmentField,
  type SegmentGroup,
} from '@/lib/segments';
import {
  createSegmentAction,
  deleteSegmentAction,
  pushSegmentToCrmAction,
  querySegmentMatchesAction,
  updateSegmentAction,
  type SegmentMatchRow,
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

function formatPersonName(row: SegmentMatchRow): string {
  const name = `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim();
  return name || '—';
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'CONFIRMED':
      return 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30';
    case 'CHECKED_IN':
      return 'bg-blue-500/15 text-blue-300 ring-blue-500/30';
    case 'PENDING':
    case 'GROUP_RESERVED':
      return 'bg-amber-500/15 text-amber-300 ring-amber-500/30';
    case 'CANCELLED':
      return 'bg-red-500/15 text-red-300 ring-red-500/30';
    default:
      return 'bg-gray-500/15 text-gray-300 ring-gray-500/30';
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
  const [readOnlyNotice, setReadOnlyNotice] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Filter bar state (always visible — people query surface)
  const [groupOp, setGroupOp] = useState<'and' | 'or'>('and');
  const [conditions, setConditions] = useState<DraftCondition[]>([
    emptyCondition(),
  ]);
  const [pushNote, setPushNote] = useState<string | null>(null);
  const [pushingId, setPushingId] = useState<string | null>(null);
  const [loadedSegmentId, setLoadedSegmentId] = useState<string | null>(null);
  const [loadSelect, setLoadSelect] = useState('');

  // Save-as-segment dialog
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveAsUpdate, setSaveAsUpdate] = useState(false);

  // Match list
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const [matchPage, setMatchPage] = useState(1);
  const [matchTotalPages, setMatchTotalPages] = useState(0);
  const [matchRows, setMatchRows] = useState<SegmentMatchRow[]>([]);
  const [matchLoading, setMatchLoading] = useState(false);
  const [matchQueried, setMatchQueried] = useState(false);
  const querySeq = useRef(0);

  // Saved segment edit/delete (list section)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const definition = useMemo(
    () => draftsToDefinition(groupOp, conditions),
    [groupOp, conditions]
  );

  const definitionKey = useMemo(
    () => JSON.stringify(definition),
    [definition]
  );

  const runQuery = useCallback(
    (page: number) => {
      const seq = ++querySeq.current;
      setMatchLoading(true);
      setError(null);
      startTransition(async () => {
        const result = await querySegmentMatchesAction(
          slug,
          eventId,
          definition,
          page
        );
        if (seq !== querySeq.current) return;
        setMatchLoading(false);
        setMatchQueried(true);
        if (result.readOnly) {
          setReadOnlyNotice(true);
          setError(null);
          setMatchCount(null);
          setMatchRows([]);
          setMatchTotalPages(0);
          return;
        }
        if (!result.success) {
          setReadOnlyNotice(false);
          setError(result.error || 'Failed to load matches');
          setMatchCount(null);
          setMatchRows([]);
          setMatchTotalPages(0);
          return;
        }
        setMatchCount(result.count ?? 0);
        setMatchPage(result.page ?? 1);
        setMatchTotalPages(result.totalPages ?? 0);
        setMatchRows(result.rows ?? []);
      });
    },
    [slug, eventId, definition]
  );

  // Live match count + list as filters change (debounced).
  useEffect(() => {
    const handle = window.setTimeout(() => {
      runQuery(1);
    }, 350);
    return () => window.clearTimeout(handle);
    // definitionKey captures filter identity; runQuery closes over definition.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional debounce on filter identity
  }, [definitionKey]);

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
        if (patch.op && (patch.op === 'in' || patch.op === 'not_in')) {
          next.listValue = next.listValue || next.value;
          next.value = '';
        }
        return next;
      })
    );
    setLoadedSegmentId(null);
  };

  const addCondition = () => {
    setConditions((prev) => [...prev, emptyCondition()]);
    setLoadedSegmentId(null);
  };

  const removeCondition = (key: string) => {
    setConditions((prev) =>
      prev.length <= 1 ? prev : prev.filter((c) => c.key !== key)
    );
    setLoadedSegmentId(null);
  };

  const loadSegment = (segmentId: string) => {
    if (!segmentId) return;
    const segment = segments.find((s) => s.id === segmentId);
    if (!segment) {
      setError('Segment not found');
      return;
    }
    const draft = definitionToDrafts(segment.definition);
    setGroupOp(draft.groupOp);
    setConditions(draft.conditions);
    setLoadedSegmentId(segment.id);
    setLoadSelect(segment.id);
    setSaveName(segment.name);
    setError(null);
  };

  const resetFilters = () => {
    setGroupOp('and');
    setConditions([emptyCondition()]);
    setLoadedSegmentId(null);
    setLoadSelect('');
    setSaveName('');
    setError(null);
  };

  const openSave = (asUpdate: boolean) => {
    const updating = asUpdate && Boolean(loadedSegmentId);
    setSaveAsUpdate(updating);
    const loaded = segments.find((s) => s.id === loadedSegmentId);
    setSaveName(updating ? (loaded?.name ?? '') : '');
    setSaveOpen(true);
    setError(null);
  };

  const saveSegment = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const name = saveName;
    const def = draftsToDefinition(groupOp, conditions);
    startTransition(async () => {
      const result =
        saveAsUpdate && loadedSegmentId
          ? await updateSegmentAction(slug, loadedSegmentId, {
              name,
              definition: def,
            })
          : await createSegmentAction(slug, eventId, { name, definition: def });
      if (!result.success) {
        if (result.readOnly) {
          setReadOnlyNotice(true);
          setError(null);
          return;
        }
        setReadOnlyNotice(false);
        setError(result.error || 'Failed to save segment');
        return;
      }
      setReadOnlyNotice(false);
      setSaveOpen(false);
      if (result.id) {
        setLoadedSegmentId(result.id);
        setLoadSelect(result.id);
      }
      router.refresh();
    });
  };

  const remove = (segment: SegmentRow) => {
    if (!window.confirm(`Delete segment "${segment.name}"?`)) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteSegmentAction(slug, segment.id);
      if (!result.success) {
        if (result.readOnly) {
          setReadOnlyNotice(true);
          setError(null);
          return;
        }
        setReadOnlyNotice(false);
        setError(result.error || 'Failed to delete segment');
      } else {
        setReadOnlyNotice(false);
        if (loadedSegmentId === segment.id) {
          setLoadedSegmentId(null);
          setLoadSelect('');
        }
        if (editingId === segment.id) setEditingId(null);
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
          if (outcome.readOnly) {
            setReadOnlyNotice(true);
            setError(null);
            return;
          }
          setReadOnlyNotice(false);
          setError(outcome.error || 'Failed to push segment to CRM');
          return;
        }
        setReadOnlyNotice(false);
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

  const renameSegment = (segment: SegmentRow) => {
    setError(null);
    startTransition(async () => {
      const result = await updateSegmentAction(slug, segment.id, {
        name: editName,
        definition: segment.definition,
      });
      if (!result.success) {
        if (result.readOnly) {
          setReadOnlyNotice(true);
          setError(null);
          return;
        }
        setReadOnlyNotice(false);
        setError(result.error || 'Failed to rename segment');
        return;
      }
      setReadOnlyNotice(false);
      setEditingId(null);
      router.refresh();
    });
  };

  const loadedName = segments.find((s) => s.id === loadedSegmentId)?.name;

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Filter className="h-6 w-6 text-blue-400" aria-hidden={true} />
            People query
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Filter attendees for {eventName} with allowlisted fields.
            Definitions compile to a safe Prisma query (never raw SQL), are
            event-scoped and paginated server-side. Save a working filter as
            a reusable segment for messaging and reports, export its
            membership as CSV, or push current membership to the configured
            CRM (Monday.com) when ready.
          </p>
        </div>
      </div>

      {readOnlyNotice ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-3 py-2 text-sm text-yellow-100"
        >
          <Eye className="h-4 w-4 shrink-0 text-yellow-400" aria-hidden={true} />
          <span>
            <strong className="font-semibold">Demo — read only</strong>
            <span className="text-yellow-100/70">
              {' '}
              · Viewing organizer data. Sign in as an admin to make changes.
            </span>
          </span>
        </div>
      ) : null}

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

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

      {/* Filter bar */}
      <section
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4"
        aria-label="People filter bar"
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-xs text-gray-400 min-w-[12rem] flex-1">
            Load segment
            <select
              value={loadSelect}
              onChange={(e) => {
                const id = e.target.value;
                setLoadSelect(id);
                if (id) loadSegment(id);
              }}
              className={fieldClass}
              aria-label="Load saved segment into filter bar"
            >
              <option value="">— Build a new filter —</option>
              {segments.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={resetFilters}
            className="rounded-lg bg-gray-700 px-3 py-2 text-sm text-gray-200 hover:bg-gray-600"
          >
            Clear filters
          </button>
          <button
            type="button"
            onClick={() => openSave(false)}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            <Save className="h-4 w-4" aria-hidden={true} />
            Save as segment
          </button>
          {loadedSegmentId && (
            <button
              type="button"
              onClick={() => openSave(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-gray-700 px-3 py-2 text-sm font-medium text-gray-100 hover:bg-gray-600"
            >
              Update &ldquo;{loadedName}&rdquo;
            </button>
          )}
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs text-gray-400">Match mode</legend>
          <div className="flex flex-wrap gap-4 text-sm text-gray-200">
            <label className="inline-flex items-center gap-2">
              <input
                type="radio"
                name="groupOp"
                checked={groupOp === 'and'}
                onChange={() => {
                  setGroupOp('and');
                  setLoadedSegmentId(null);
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
                  setLoadedSegmentId(null);
                }}
              />
              Match any condition (OR)
            </label>
          </div>
        </fieldset>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-gray-300">Conditions</h2>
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
                              value: v ? new Date(v).toISOString() : '',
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
      </section>

      {/* Matching attendees */}
      <section
        className="rounded-xl border border-gray-700 bg-gray-900/40 overflow-hidden"
        aria-label="Matching attendees"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-gray-200">
            <Users className="h-4 w-4 text-blue-400" aria-hidden={true} />
            <span className="font-medium">Matching attendees</span>
            <span
              className="tabular-nums text-blue-300"
              aria-live="polite"
              aria-atomic="true"
            >
              {matchLoading && !matchQueried
                ? 'Loading…'
                : matchCount == null
                  ? '—'
                  : `${matchCount} match${matchCount === 1 ? '' : 'es'}`}
            </span>
            {matchLoading && matchQueried && (
              <span className="text-xs text-gray-500">Updating…</span>
            )}
          </div>
          <p className="text-xs text-gray-500">
            Page size {SEGMENT_MATCH_PAGE_SIZE} · server-side only
          </p>
        </div>

        {matchQueried && matchCount === 0 && !matchLoading ? (
          <div className="px-6 py-12 text-center">
            <p className="text-gray-300 font-medium">No matching attendees</p>
            <p className="text-sm text-gray-500 mt-1">
              Try loosening a condition or switching from AND to OR. The filter
              is correct — zero registrations match it for this event.
            </p>
          </div>
        ) : matchRows.length === 0 && !matchQueried ? (
          <div className="px-6 py-12 text-center text-sm text-gray-500">
            Building filter…
          </div>
        ) : matchRows.length === 0 && matchLoading ? (
          <div className="px-6 py-12 text-center text-sm text-gray-500">
            Loading matches…
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm text-left">
                <thead className="bg-gray-800/80 text-gray-400 text-xs uppercase tracking-wide">
                  <tr>
                    <th className="px-4 py-3 font-medium">Name</th>
                    <th className="px-4 py-3 font-medium">Email</th>
                    <th className="px-4 py-3 font-medium">Organization</th>
                    <th className="px-4 py-3 font-medium">Ticket</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Registered</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800">
                  {matchRows.map((row) => (
                    <tr
                      key={row.id}
                      className="bg-gray-900/40 hover:bg-gray-800/40"
                    >
                      <td className="px-4 py-3 font-medium text-gray-100">
                        {formatPersonName(row)}
                        {row.jobTitle ? (
                          <div className="text-xs text-gray-500 font-normal">
                            {row.jobTitle}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-gray-300">{row.email}</td>
                      <td className="px-4 py-3 text-gray-400">
                        {row.organization || '—'}
                      </td>
                      <td className="px-4 py-3 text-gray-400">
                        {row.ticketTypeName || '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${statusBadgeClass(row.status)}`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-gray-400 tabular-nums whitespace-nowrap">
                        {new Date(row.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {matchTotalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-800 px-4 py-3 text-sm text-gray-300">
                <span className="tabular-nums text-gray-400">
                  Page {matchPage} of {matchTotalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={matchPage <= 1 || matchLoading || isPending}
                    onClick={() => runQuery(matchPage - 1)}
                    className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-medium hover:bg-gray-700 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden={true} />
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={
                      matchPage >= matchTotalPages || matchLoading || isPending
                    }
                    onClick={() => runQuery(matchPage + 1)}
                    className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-medium hover:bg-gray-700 disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden={true} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* Save dialog */}
      {saveOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-segment-title"
        >
          <form
            onSubmit={saveSegment}
            className="w-full max-w-md space-y-4 rounded-xl border border-gray-700 bg-gray-900 p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2
                id="save-segment-title"
                className="text-lg font-semibold text-white"
              >
                {saveAsUpdate ? 'Update segment' : 'Save as segment'}
              </h2>
              <button
                type="button"
                onClick={() => setSaveOpen(false)}
                className="rounded p-1 text-gray-400 hover:bg-gray-800"
                aria-label="Close"
              >
                <X className="h-4 w-4" aria-hidden={true} />
              </button>
            </div>
            <label className="block text-xs text-gray-400">
              Name *
              <input
                required
                maxLength={MAX_SEGMENT_NAME_LENGTH}
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                className={fieldClass}
                placeholder="e.g. Checked-in VIP scholarship recipients"
                autoFocus
              />
            </label>
            <p className="text-xs text-gray-500">
              Current filter: {formatDefinitionSummary(definition)}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSaveOpen(false)}
                className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-gray-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending || !saveName.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {saveAsUpdate ? 'Save changes' : 'Create segment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Saved segments library */}
      <section className="space-y-3" aria-label="Saved segments">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-white">Saved segments</h2>
          <button
            type="button"
            onClick={() => {
              resetFilters();
              openSave(false);
            }}
            className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden={true} />
            New from current filter
          </button>
        </div>

        {segments.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-700 bg-gray-900/40 px-6 py-10 text-center">
            <p className="text-gray-300 font-medium">No saved segments yet</p>
            <p className="text-sm text-gray-500 mt-1">
              Build a filter above, then use &ldquo;Save as segment&rdquo; to
              reuse it later.
            </p>
          </div>
        ) : (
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
                      {editingId === segment.id ? (
                        <input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className={fieldClass}
                          maxLength={MAX_SEGMENT_NAME_LENGTH}
                          aria-label="Segment name"
                        />
                      ) : (
                        segment.name
                      )}
                    </td>
                    <td className="px-4 py-3 text-gray-400 max-w-md truncate">
                      {formatDefinitionSummary(segment.definition)}
                    </td>
                    <td className="px-4 py-3 text-gray-400 tabular-nums whitespace-nowrap">
                      {new Date(segment.updatedAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {editingId === segment.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => renameSegment(segment)}
                            disabled={isPending || !editName.trim()}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-blue-300 hover:bg-blue-500/10 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-gray-400 hover:bg-gray-700"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => loadSegment(segment.id)}
                            disabled={isPending}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-blue-300 hover:bg-blue-500/10 disabled:opacity-50"
                            aria-label={`Load ${segment.name} into filter bar`}
                          >
                            Load
                          </button>
                          <a
                            href={`/organizer/events/${encodeURIComponent(
                              slug
                            )}/segments/export?segmentId=${encodeURIComponent(
                              segment.id
                            )}`}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-emerald-300 hover:bg-emerald-500/10"
                            aria-label={`Export ${segment.name} as CSV`}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden={true} />
                            Export CSV
                          </a>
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
                            onClick={() => {
                              setEditingId(segment.id);
                              setEditName(segment.name);
                            }}
                            disabled={isPending}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50"
                            aria-label={`Rename ${segment.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden={true} />
                            Rename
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
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
