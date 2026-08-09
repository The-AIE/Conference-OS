'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #832: shared navigation-editor UI. Used by both
 * `/organizer/admin/navigation` (site header + the two footer columns) and
 * `/organizer/events/[slug]/navigation` (one event's header nav) — the
 * add/rename/reorder/hide/nest/delete mechanics are identical, only the
 * scope/placement/eventId target and whether grouping is offered differ.
 *
 * Reordering is up/down buttons (matching this codebase's existing pattern
 * in `tickets/ticket-types-manager.tsx`'s tier reordering), not drag-and-drop
 * — the issue's own sketch says "reorder (drag)" but up/down buttons satisfy
 * the acceptance criterion ("reordering persists ... without a deploy")
 * without adding a new dependency, and match how the rest of the organizer
 * UI already does this.
 *
 * Nesting is decided only at creation time (a new link can be created
 * top-level or under an existing top-level item) — an existing row's parent
 * cannot be changed later from this UI. That is a deliberate scope cut, not
 * an oversight: re-parenting an existing row (and everything under it) adds
 * real edge-case surface (what happens to ITS children, does its `visible`
 * carry over) for a feature whose acceptance criteria never actually asks
 * for re-parenting, only add/rename/reorder/hide/nest.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { NavPlacement, NavScope } from '@prisma/client';
import {
  deleteNavItem,
  materializeEventHeaderNav,
  moveNavItem,
  upsertNavItem,
  type MaterializeEventHeaderNavItem,
} from '@/lib/nav-items-actions';
import {
  hasRenderedNavHref,
  isSeededNavItemId,
  rowsAreSeededDefaults,
  type NavItemRow,
} from '@/lib/nav-items';

export interface NavItemEditorProps {
  scope: NavScope;
  placement: NavPlacement;
  /** Required when scope === 'EVENT'. */
  eventId?: string;
  title: string;
  description?: string;
  /** HEADER placements support one level of nesting; footer columns stay flat. */
  allowGroups?: boolean;
  initialRows: NavItemRow[];
  /**
   * #832 guardrail: "never let an editor orphan Register" — a non-blocking
   * warning (never a hard block; an organizer may legitimately want
   * Register hidden, e.g. a sold-out event pointing elsewhere) shown when
   * no visible row resolves to the event's Register page. Event-scope only.
   */
  registerHref?: string;
}

interface DraftState {
  label: string;
  href: string;
  external: boolean;
  parentId: string; // '' = top-level
  isGroup: boolean;
}

const EMPTY_DRAFT: DraftState = {
  label: '',
  href: '',
  external: false,
  parentId: '',
  isGroup: false,
};

const MAX_LABEL_LENGTH = 60;

function byOrder(a: NavItemRow, b: NavItemRow): number {
  return a.order - b.order;
}

export function NavItemEditor({
  scope,
  placement,
  eventId,
  title,
  description,
  allowGroups = false,
  initialRows,
  registerHref,
}: NavItemEditorProps) {
  const router = useRouter();
  // Not local state: every mutation goes through a server action and then
  // `router.refresh()`, which re-renders this component with fresh
  // `initialRows` from the server. Copying it into `useState` once would
  // freeze the list at first mount and silently stop reflecting later
  // prop updates.
  const rows = initialRows;
  const seededDefaults = rowsAreSeededDefaults(rows);
  const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const tops = rows.filter((r) => r.parentId === null).sort(byOrder);
  const childrenOf = (id: string) => rows.filter((r) => r.parentId === id).sort(byOrder);

  // Only an explicit group placeholder (href === '#', created via "Add
  // group") is offered as a nesting target — NOT an ordinary top-level
  // link. Offering a plain link would let an organizer nest a child under
  // it and silently convert it into a group (its own href stops being
  // clickable, per `buildNavTree()`'s "ignore a parent's href once it has
  // children" rule) with no warning that just happened. Restricting to
  // real groups also means a group can receive any number of children —
  // an earlier version of this filter accidentally excluded any group that
  // already had one, capping every group at exactly one child (#832 PR
  // #990 round 1 finding).
  const nestableParents = tops.filter((t) => t.href === '#');

  // No rows means the public renderer is using its built-in defaults, which
  // include Register. Seeded preview rows are real tree shape, so inspect
  // them the same way as saved rows — a visible child under a hidden parent
  // must still raise the warning.
  const hasVisibleRegisterLink = registerHref
    ? rows.length === 0 || hasRenderedNavHref(rows, registerHref)
    : true;

  function toMaterializeItems(nextRows: NavItemRow[]): MaterializeEventHeaderNavItem[] {
    return nextRows.map((row) => ({
      tempId: row.id,
      parentTempId: row.parentId,
      label: row.label,
      href: row.href,
      external: row.external,
      visible: row.visible,
      order: row.order,
    }));
  }

  /**
   * #1223: when the editor is showing code-derived defaults (zero DB rows),
   * any first write must persist the full visible working set so the public
   * override never becomes a single-item list.
   */
  async function materializeWorkingSet(
    nextRows: NavItemRow[]
  ): Promise<{ ok: boolean; error?: string }> {
    if (!eventId) {
      return { ok: false, error: 'Missing event context.' };
    }
    return materializeEventHeaderNav({
      eventId,
      items: toMaterializeItems(nextRows),
    });
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setError(null);
  }

  function openAddLink() {
    setDraft(EMPTY_DRAFT);
    setEditingId(null);
    setFormOpen(true);
    setError(null);
  }

  function openAddGroup() {
    setDraft({ ...EMPTY_DRAFT, isGroup: true, href: '#' });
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
      isGroup: row.href === '#',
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
    const href = draft.isGroup ? '#' : draft.href.trim();
    if (!draft.isGroup && href.length === 0) {
      setError('Link is required.');
      return;
    }
    if (!draft.isGroup && href === '#') {
      setError('Use “Add group” to create a navigation group.');
      return;
    }

    startTransition(async () => {
      const existing = editingId ? rows.find((r) => r.id === editingId) : undefined;
      const external = draft.isGroup ? false : draft.external;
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
          const parentId = draft.parentId || null;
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
        placement,
        eventId,
        parentId: editingId ? existing?.parentId ?? null : draft.parentId || null,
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
        placement,
        eventId,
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
        `Delete "${row.label}" and its ${childCount} nested link${childCount === 1 ? '' : 's'}?`
      )
    ) {
      return;
    }
    startTransition(async () => {
      if (seededDefaults) {
        // Drop the row and any direct children (depth is capped at one).
        const dropIds = new Set([
          row.id,
          ...rows.filter((r) => r.parentId === row.id).map((r) => r.id),
        ]);
        const nextRows = rows.filter((r) => !dropIds.has(r.id));
        if (nextRows.length === 0) {
          // Saving an empty set would leave zero DB rows — same as defaults.
          // Keep the preview until the organizer has something to persist.
          setError(
            'Cannot delete every default link before the first save. Hide items you do not want instead, or add a replacement first.'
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

  function move(row: NavItemRow, direction: 'up' | 'down') {
    setError(null);
    startTransition(async () => {
      if (seededDefaults) {
        const siblings = rows
          .filter((r) => r.parentId === row.parentId)
          .sort(byOrder);
        const idx = siblings.findIndex((s) => s.id === row.id);
        const swapWith = direction === 'up' ? idx - 1 : idx + 1;
        if (idx === -1 || swapWith < 0 || swapWith >= siblings.length) {
          setError('Already at the edge.');
          return;
        }
        const a = siblings[idx]!;
        const b = siblings[swapWith]!;
        const nextRows = rows.map((r) => {
          if (r.id === a.id) return { ...r, order: b.order };
          if (r.id === b.id) return { ...r, order: a.order };
          return r;
        });
        const result = await materializeWorkingSet(nextRows);
        if (!result.ok) {
          setError(result.error ?? 'Something went wrong.');
          return;
        }
        router.refresh();
        return;
      }

      const result = await moveNavItem(row.id, direction);
      if (!result.ok) {
        setError(result.error ?? 'Something went wrong.');
        return;
      }
      router.refresh();
    });
  }

  function renderRow(row: NavItemRow, siblings: NavItemRow[], indent: boolean) {
    const idx = siblings.findIndex((s) => s.id === row.id);
    const isGroupHeader = row.href === '#' && row.parentId === null;
    return (
      <li
        key={row.id}
        className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-sm ${indent ? 'ml-6' : ''}`}
      >
        <div className="min-w-0">
          <p className={`font-medium ${row.visible ? 'text-white' : 'text-gray-500'}`}>
            {row.label}
            {isSeededNavItemId(row.id) && (
              <span className="ml-2 rounded border border-sky-700/60 bg-sky-950/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                Default
              </span>
            )}
            {!row.visible && <span className="ml-2 text-xs uppercase tracking-wide text-gray-500">Hidden</span>}
          </p>
          <p className="truncate text-xs text-gray-400">
            {isGroupHeader ? 'Group — links live in its children' : row.href}
            {row.external && ' · opens in new tab'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => move(row, 'up')}
            disabled={pending || idx <= 0}
            aria-label={`Move ${row.label} up`}
            className="rounded p-1.5 text-gray-300 hover:bg-gray-700 disabled:opacity-30"
          >
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            onClick={() => move(row, 'down')}
            disabled={pending || idx === -1 || idx >= siblings.length - 1}
            aria-label={`Move ${row.label} down`}
            className="rounded p-1.5 text-gray-300 hover:bg-gray-700 disabled:opacity-30"
          >
            <ArrowDown size={14} />
          </button>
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
      </li>
    );
  }

  return (
    <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">{title}</h3>
          {description && <p className="mt-1 text-sm text-gray-400">{description}</p>}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={openAddLink}
            disabled={pending}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-600 bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50"
          >
            <Plus size={14} /> Add link
          </button>
          {allowGroups && (
            <button
              type="button"
              onClick={openAddGroup}
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-md border border-gray-600 bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50"
            >
              <FolderPlus size={14} /> Add group
            </button>
          )}
        </div>
      </div>

      {registerHref && !hasVisibleRegisterLink && (
        <p className="mb-3 rounded-md border border-amber-700/50 bg-amber-900/20 px-3 py-2 text-sm text-amber-300">
          No visible link points to Register. Attendees can still reach it directly, but nothing in this nav does.
        </p>
      )}

      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-gray-700 px-3 py-6 text-center text-sm text-gray-500">
          No custom links yet — the public site is showing its built-in defaults for this section.
        </p>
      ) : (
        <ul className="space-y-2">
          {tops.flatMap((top) => {
            const children = childrenOf(top.id);
            return [
              renderRow(top, tops, false),
              ...children.map((child) => renderRow(child, children, true)),
            ];
          })}
        </ul>
      )}

      {formOpen && (
        <div className="mt-4 rounded-lg border border-gray-600 bg-gray-900/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-white">
              {editingId ? 'Edit link' : draft.isGroup ? 'New group' : 'New link'}
            </h4>
            <button type="button" onClick={closeForm} aria-label="Cancel" className="text-gray-400 hover:text-white">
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
                onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                className="mt-1 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 text-white"
              />
            </label>
            {!draft.isGroup && (
              <>
                <label className="block text-sm text-gray-300 sm:col-span-2">
                  Link
                  <input
                    type="text"
                    value={draft.href}
                    placeholder={draft.external ? 'https://example.com' : '/news'}
                    onChange={(e) => setDraft((d) => ({ ...d, href: e.target.value }))}
                    className="mt-1 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 text-white"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-300">
                  <input
                    type="checkbox"
                    checked={draft.external}
                    onChange={(e) => setDraft((d) => ({ ...d, external: e.target.checked }))}
                  />
                  Opens outside this site
                </label>
                {allowGroups && !editingId && (
                  <label className="block text-sm text-gray-300">
                    Nest under
                    <select
                      value={draft.parentId}
                      onChange={(e) => setDraft((d) => ({ ...d, parentId: e.target.value }))}
                      className="mt-1 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 text-white"
                    >
                      <option value="">None — top level</option>
                      {nestableParents.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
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
