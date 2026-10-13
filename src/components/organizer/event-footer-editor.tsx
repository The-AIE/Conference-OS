'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1232 / #2282: footer link-column editor. Columns are top-level NavItem
 * groups (href `#`); links nest under them — the same parent/child shape
 * the header editor uses for dropdown groups. Drag-and-drop reorders both
 * columns and links-within-a-column via `@dnd-kit/core` (already a project
 * dependency; no new package).
 *
 * `scope="EVENT"` edits one event (requires `eventId`). `scope="SITE"`
 * edits the All Things AI site footer and takes no event id.
 *
 * Empty DB state is seeded by the page with synthetic `seed:…` ids
 * (Default badge). The first mutation materializes the full working set
 * so a single edit cannot flip the public null→rows contract to a
 * one-item override (#1223 pattern).
 */

import {
  useMemo,
  useState,
  useTransition,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  Eye,
  EyeOff,
  FolderPlus,
  GripVertical,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteNavItem,
  materializeEventFooterNav,
  materializeSiteFooterNav,
  reorderNavSiblings,
  upsertNavItem,
  type MaterializeEventFooterNavItem,
} from '@/lib/nav-items-actions';
import {
  isSeededNavItemId,
  rowsAreSeededDefaults,
  type NavItemRow,
} from '@/lib/nav-items';

export interface EventFooterEditorProps {
  /** SITE = All Things AI site footer (#2282). EVENT = one event's columns. */
  scope?: 'SITE' | 'EVENT';
  /** Required when scope is EVENT. */
  eventId?: string;
  eventSlug?: string;
  title?: string;
  description?: string;
  initialRows: NavItemRow[];
}

interface DraftState {
  label: string;
  href: string;
  external: boolean;
  /** Column id for a new link; empty when drafting a column. */
  parentId: string;
  isColumn: boolean;
}

const EMPTY_DRAFT: DraftState = {
  label: '',
  href: '',
  external: false,
  parentId: '',
  isColumn: false,
};

const MAX_LABEL_LENGTH = 60;

function byOrder(a: NavItemRow, b: NavItemRow): number {
  return a.order - b.order;
}

function arrayMove<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice();
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(to, 0, item);
  return next;
}

function toMaterializeItems(rows: NavItemRow[]): MaterializeEventFooterNavItem[] {
  return rows.map((row) => ({
    tempId: row.id,
    parentTempId: row.parentId,
    label: row.label,
    href: row.href,
    external: row.external,
    visible: row.visible,
    order: row.order,
  }));
}

function DraggableRow({
  id,
  disabled,
  children,
}: {
  id: string;
  disabled?: boolean;
  children: (handleProps: {
    attributes: ReturnType<typeof useDraggable>['attributes'];
    listeners: ReturnType<typeof useDraggable>['listeners'];
  }) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    transform,
    isDragging,
  } = useDraggable({ id, disabled });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id, disabled });

  const setNodeRef = (node: HTMLElement | null) => {
    setDragRef(node);
    setDropRef(node);
  };

  const style: CSSProperties = {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
      : undefined,
    opacity: isDragging ? 0.6 : 1,
    outline: isOver ? '1px solid rgb(56 189 248 / 0.5)' : undefined,
  };

  return (
    <div ref={setNodeRef} style={style} className="touch-none">
      {children({ attributes, listeners })}
    </div>
  );
}

export function EventFooterEditor({
  scope = 'EVENT',
  eventId,
  eventSlug,
  title = 'Event footer columns',
  description,
  initialRows,
}: EventFooterEditorProps) {
  const router = useRouter();
  const rows = initialRows;
  const seededDefaults = rowsAreSeededDefaults(rows);
  const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  const columns = useMemo(
    () => rows.filter((r) => r.parentId === null).sort(byOrder),
    [rows]
  );
  const childrenOf = (id: string) =>
    rows.filter((r) => r.parentId === id).sort(byOrder);

  async function materializeWorkingSet(
    nextRows: NavItemRow[]
  ): Promise<{ ok: boolean; error?: string }> {
    const items = toMaterializeItems(nextRows);
    if (scope === 'SITE') {
      return materializeSiteFooterNav({ items });
    }
    if (!eventId) {
      return { ok: false, error: 'Missing event context.' };
    }
    return materializeEventFooterNav({ eventId, items });
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setError(null);
  }

  function openAddColumn() {
    setDraft({ ...EMPTY_DRAFT, isColumn: true, href: '#' });
    setEditingId(null);
    setFormOpen(true);
    setError(null);
  }

  function openAddLink(parentId?: string) {
    setDraft({
      ...EMPTY_DRAFT,
      parentId: parentId ?? columns[0]?.id ?? '',
    });
    setEditingId(null);
    setFormOpen(true);
    setError(null);
  }

  function openEdit(row: NavItemRow) {
    setDraft({
      label: row.label,
      href: row.href,
      external: row.external,
      parentId: row.parentId ?? '',
      isColumn: row.href === '#' && row.parentId === null,
    });
    setEditingId(row.id);
    setFormOpen(true);
    setError(null);
  }

  function submit() {
    setError(null);
    const label = draft.label.trim();
    if (label.length === 0) {
      setError('Label is required.');
      return;
    }
    if (label.length > MAX_LABEL_LENGTH) {
      setError(`Label must be ${MAX_LABEL_LENGTH} characters or fewer.`);
      return;
    }
    const href = draft.isColumn ? '#' : draft.href.trim();
    if (!draft.isColumn && href.length === 0) {
      setError('Link is required.');
      return;
    }
    if (!draft.isColumn && href === '#') {
      setError('Use “Add column” to create a footer column.');
      return;
    }
    if (!draft.isColumn && !draft.parentId && !editingId) {
      setError('Pick a column for this link.');
      return;
    }

    startTransition(async () => {
      const existing = editingId ? rows.find((r) => r.id === editingId) : undefined;
      const external = draft.isColumn ? false : draft.external;
      const visible = existing?.visible ?? true;

      if (seededDefaults) {
        let nextRows: NavItemRow[];
        if (editingId && existing) {
          nextRows = rows.map((r) =>
            r.id === editingId
              ? { ...r, label, href, external, visible }
              : r
          );
        } else {
          const parentId = draft.isColumn ? null : draft.parentId || null;
          const siblingOrders = rows
            .filter((r) => r.parentId === parentId)
            .map((r) => r.order);
          const order =
            siblingOrders.length === 0 ? 0 : Math.max(...siblingOrders) + 1;
          nextRows = [
            ...rows,
            {
              id: `seed:new:${Date.now()}`,
              label,
              href,
              external,
              visible,
              order,
              parentId,
            },
          ];
        }
        const result = await materializeWorkingSet(nextRows);
        if (!result.ok) {
          setError(result.error ?? 'Something went wrong.');
          return;
        }
        closeForm();
        router.refresh();
        return;
      }

      const result = await upsertNavItem({
        id: editingId ?? undefined,
        scope,
        placement: 'FOOTER',
        eventId: scope === 'EVENT' ? eventId : null,
        parentId: editingId
          ? existing?.parentId ?? null
          : draft.isColumn
            ? null
            : draft.parentId || null,
        label,
        href,
        external,
        visible,
      });
      if (!result.ok) {
        setError(result.error ?? 'Something went wrong.');
        return;
      }
      closeForm();
      router.refresh();
    });
  }

  function toggleVisible(row: NavItemRow) {
    setError(null);
    startTransition(async () => {
      if (seededDefaults) {
        const nextRows = rows.map((r) =>
          r.id === row.id ? { ...r, visible: !r.visible } : r
        );
        const result = await materializeWorkingSet(nextRows);
        if (!result.ok) {
          setError(result.error ?? 'Something went wrong.');
          return;
        }
        router.refresh();
        return;
      }

      const result = await upsertNavItem({
        id: row.id,
        scope,
        placement: 'FOOTER',
        eventId: scope === 'EVENT' ? eventId : null,
        parentId: row.parentId,
        label: row.label,
        href: row.href,
        external: row.external,
        visible: !row.visible,
      });
      if (!result.ok) {
        setError(result.error ?? 'Something went wrong.');
        return;
      }
      router.refresh();
    });
  }

  function remove(row: NavItemRow) {
    setError(null);
    const childCount = childrenOf(row.id).length;
    if (
      childCount > 0 &&
      !window.confirm(
        `Delete "${row.label}" and its ${childCount} link${childCount === 1 ? '' : 's'}?`
      )
    ) {
      return;
    }
    startTransition(async () => {
      if (seededDefaults) {
        const dropIds = new Set([
          row.id,
          ...rows.filter((r) => r.parentId === row.id).map((r) => r.id),
        ]);
        const nextRows = rows.filter((r) => !dropIds.has(r.id));
        if (nextRows.length === 0) {
          setError(
            'Cannot delete every default column before the first save. Hide items you do not want instead, or add a replacement first.'
          );
          return;
        }
        const result = await materializeWorkingSet(nextRows);
        if (!result.ok) {
          setError(result.error ?? 'Something went wrong.');
          return;
        }
        router.refresh();
        return;
      }

      const result = await deleteNavItem(row.id);
      if (!result.ok) {
        setError(result.error ?? 'Something went wrong.');
        return;
      }
      router.refresh();
    });
  }

  function applySiblingOrder(siblingIds: string[], parentId: string | null) {
    startTransition(async () => {
      if (seededDefaults) {
        const orderById = new Map(siblingIds.map((id, i) => [id, i]));
        const nextRows = rows.map((r) => {
          if (r.parentId !== parentId) return r;
          const nextOrder = orderById.get(r.id);
          return nextOrder === undefined ? r : { ...r, order: nextOrder };
        });
        const result = await materializeWorkingSet(nextRows);
        if (!result.ok) {
          setError(result.error ?? 'Something went wrong.');
          return;
        }
        router.refresh();
        return;
      }

      const result = await reorderNavSiblings(siblingIds);
      if (!result.ok) {
        setError(result.error ?? 'Something went wrong.');
        return;
      }
      router.refresh();
    });
  }

  function onColumnDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = columns.map((c) => c.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    setError(null);
    applySiblingOrder(arrayMove(ids, from, to), null);
  }

  function onLinkDragEnd(parentId: string, links: NavItemRow[]) {
    return (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const ids = links.map((l) => l.id);
      const from = ids.indexOf(String(active.id));
      const to = ids.indexOf(String(over.id));
      if (from < 0 || to < 0) return;
      setError(null);
      applySiblingOrder(arrayMove(ids, from, to), parentId);
    };
  }

  function renderLinkRow(row: NavItemRow) {
    return (
      <DraggableRow key={row.id} id={row.id} disabled={pending}>
        {({ attributes, listeners }) => (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-700 bg-gray-900/50 px-3 py-2 text-sm">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                className="shrink-0 cursor-grab rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-300 active:cursor-grabbing disabled:opacity-30"
                aria-label={`Drag ${row.label}`}
                disabled={pending}
                {...attributes}
                {...listeners}
              >
                <GripVertical size={14} />
              </button>
              <div className="min-w-0">
                <p
                  className={`font-medium ${row.visible ? 'text-white' : 'text-gray-500'}`}
                >
                  {row.label}
                  {isSeededNavItemId(row.id) && (
                    <span className="ml-2 rounded border border-sky-700/60 bg-sky-950/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                      Default
                    </span>
                  )}
                  {!row.visible && (
                    <span className="ml-2 text-xs uppercase tracking-wide text-gray-500">
                      Hidden
                    </span>
                  )}
                </p>
                <p className="truncate text-xs text-gray-400">
                  {row.href}
                  {row.external && ' · opens in new tab'}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => toggleVisible(row)}
                disabled={pending}
                aria-label={row.visible ? `Hide ${row.label}` : `Show ${row.label}`}
                className="rounded p-1.5 text-gray-300 hover:bg-gray-700 disabled:opacity-30"
              >
                {row.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <button
                type="button"
                onClick={() => openEdit(row)}
                disabled={pending}
                aria-label={`Edit ${row.label}`}
                className="rounded p-1.5 text-gray-300 hover:bg-gray-700 disabled:opacity-30"
              >
                <Pencil size={14} />
              </button>
              <button
                type="button"
                onClick={() => remove(row)}
                disabled={pending}
                aria-label={`Delete ${row.label}`}
                className="rounded p-1.5 text-red-400 hover:bg-gray-700 disabled:opacity-30"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        )}
      </DraggableRow>
    );
  }

  return (
    <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">{title}</h3>
          {description && (
            <p className="mt-1 text-sm text-gray-400">{description}</p>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => openAddLink()}
            disabled={pending || columns.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-600 bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50"
          >
            <Plus size={14} /> Add link
          </button>
          <button
            type="button"
            onClick={openAddColumn}
            disabled={pending}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-600 bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50"
          >
            <FolderPlus size={14} /> Add column
          </button>
        </div>
      </div>

      {columns.length === 0 ? (
        <p className="rounded-md border border-dashed border-gray-700 px-3 py-6 text-center text-sm text-gray-500">
          {scope === 'SITE'
            ? 'No footer columns saved — the public site is showing its built-in columns.'
            : 'No footer columns yet — the public site is showing its built-in flat link list.'}
        </p>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onColumnDragEnd}
        >
          <div className="grid gap-4 lg:grid-cols-3">
            {columns.map((column) => {
              const links = childrenOf(column.id);
              return (
                <DraggableRow key={column.id} id={column.id} disabled={pending}>
                  {({ attributes, listeners }) => (
                    <div className="rounded-lg border border-gray-700 bg-gray-900/40 p-3">
                      <div className="mb-3 flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <button
                            type="button"
                            className="mt-0.5 shrink-0 cursor-grab rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-300 active:cursor-grabbing disabled:opacity-30"
                            aria-label={`Drag column ${column.label}`}
                            disabled={pending}
                            {...attributes}
                            {...listeners}
                          >
                            <GripVertical size={14} />
                          </button>
                          <div className="min-w-0">
                            <p
                              className={`font-semibold ${
                                column.visible ? 'text-white' : 'text-gray-500'
                              }`}
                            >
                              {column.label}
                              {isSeededNavItemId(column.id) && (
                                <span className="ml-2 rounded border border-sky-700/60 bg-sky-950/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                                  Default
                                </span>
                              )}
                              {!column.visible && (
                                <span className="ml-2 text-xs uppercase tracking-wide text-gray-500">
                                  Hidden
                                </span>
                              )}
                            </p>
                            <p className="text-xs text-gray-500">Column</p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => toggleVisible(column)}
                            disabled={pending}
                            aria-label={
                              column.visible
                                ? `Hide ${column.label}`
                                : `Show ${column.label}`
                            }
                            className="rounded p-1.5 text-gray-300 hover:bg-gray-700 disabled:opacity-30"
                          >
                            {column.visible ? (
                              <Eye size={14} />
                            ) : (
                              <EyeOff size={14} />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(column)}
                            disabled={pending}
                            aria-label={`Edit ${column.label}`}
                            className="rounded p-1.5 text-gray-300 hover:bg-gray-700 disabled:opacity-30"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => remove(column)}
                            disabled={pending}
                            aria-label={`Delete ${column.label}`}
                            className="rounded p-1.5 text-red-400 hover:bg-gray-700 disabled:opacity-30"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>

                      {/* Nested DnD for links inside this column. Nested
                          DndContext scopes drag events so column drag and
                          link drag do not fight each other. */}
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragEnd={onLinkDragEnd(column.id, links)}
                      >
                        <div className="space-y-2">
                          {links.length === 0 ? (
                            <p className="rounded border border-dashed border-gray-700 px-2 py-3 text-center text-xs text-gray-500">
                              No links in this column
                            </p>
                          ) : (
                            links.map((link) => renderLinkRow(link))
                          )}
                        </div>
                      </DndContext>

                      <button
                        type="button"
                        onClick={() => openAddLink(column.id)}
                        disabled={pending}
                        className="mt-3 inline-flex w-full items-center justify-center gap-1 rounded-md border border-gray-700 px-2 py-1.5 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                      >
                        <Plus size={12} /> Add link
                      </button>
                    </div>
                  )}
                </DraggableRow>
              );
            })}
          </div>
        </DndContext>
      )}

      {formOpen && (
        <div className="mt-4 rounded-lg border border-gray-600 bg-gray-900/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-white">
              {editingId
                ? draft.isColumn
                  ? 'Edit column'
                  : 'Edit link'
                : draft.isColumn
                  ? 'New column'
                  : 'New link'}
            </h4>
            <button
              type="button"
              onClick={closeForm}
              aria-label="Cancel"
              className="text-gray-400 hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm text-gray-300 sm:col-span-2">
              Label
              <input
                type="text"
                value={draft.label}
                maxLength={MAX_LABEL_LENGTH}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, label: e.target.value }))
                }
                className="mt-1 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 text-white"
              />
            </label>
            {!draft.isColumn && (
              <>
                <label className="block text-sm text-gray-300 sm:col-span-2">
                  Link
                  <input
                    type="text"
                    value={draft.href}
                    placeholder={
                      draft.external
                        ? 'https://example.com'
                        : scope === 'SITE'
                          ? '/ or https://allthingsai.org/…'
                          : `/events/${eventSlug ?? ''}/schedule`
                    }
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, href: e.target.value }))
                    }
                    className="mt-1 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 text-white"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-300">
                  <input
                    type="checkbox"
                    checked={draft.external}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, external: e.target.checked }))
                    }
                  />
                  Opens outside this site
                </label>
                {!editingId && (
                  <label className="block text-sm text-gray-300">
                    Column
                    <select
                      value={draft.parentId}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, parentId: e.target.value }))
                      }
                      className="mt-1 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 text-white"
                    >
                      <option value="">Select a column…</option>
                      {columns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
          </div>
          {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={pending}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {editingId ? 'Save' : 'Add'}
            </button>
            <button
              type="button"
              onClick={closeForm}
              disabled={pending}
              className="rounded-md border border-gray-600 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!formOpen && error && <p className="mt-3 text-sm text-red-400">{error}</p>}
    </section>
  );
}
