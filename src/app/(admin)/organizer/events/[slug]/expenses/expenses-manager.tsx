'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Plus,
  Trash2,
  Download,
  Wallet,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Info,
  X,
} from 'lucide-react';
import {
  buildExpenseCsv,
  computeExpenseSummary,
  formatUsd,
  type PnlStatement,
} from '@/lib/expenses-core';
import { resolveExpenseVendorName } from '@/lib/vendors-core';
import {
  createExpenseCategoryAction,
  updateExpenseCategoryAction,
  deleteExpenseCategoryAction,
  createExpenseItemAction,
  updateExpenseItemAction,
  deleteExpenseItemAction,
  type ExpenseItemFormInput,
} from './actions';

interface VendorOption {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  quoteAmountCents: number | null;
  quoteReference: string | null;
  quoteUrl: string | null;
}

interface VendorRecordSummary {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  quoteAmountCents: number | null;
  quoteReference: string | null;
  quoteUrl: string | null;
}

interface ItemRow {
  id: string;
  categoryId: string;
  description: string;
  vendor: string | null;
  vendorId: string | null;
  vendorRecord: VendorRecordSummary | null;
  budgetedCents: number;
  actualCents: number | null;
  paid: boolean;
  /** yyyy-mm-dd or null (serialized for the date input). */
  incurredOn: string | null;
  notes: string | null;
  displayOrder: number;
}

interface CategoryRow {
  id: string;
  name: string;
  description: string | null;
  displayOrder: number;
  items: ItemRow[];
}

interface Props {
  eventId: string;
  slug: string;
  categories: CategoryRow[];
  vendors: VendorOption[];
  pnl: PnlStatement;
}

/** "1,234.56" | "$1,234" → cents; empty/invalid → null. */
function parseDollars(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, '');
  if (cleaned === '') return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
}

function centsToInput(cents: number | null): string {
  if (cents == null) return '';
  return (cents / 100).toFixed(2).replace(/\.00$/, '');
}

const cellInput =
  'w-full rounded border border-transparent bg-transparent px-2 py-1.5 text-sm text-gray-200 hover:border-gray-700 focus:border-blue-500 focus:bg-gray-900 focus:outline-none';
const moneyInput = `${cellInput} text-right tabular-nums`;

export default function ExpensesManager({
  eventId,
  slug,
  categories,
  vendors,
  pnl,
}: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [newCategoryName, setNewCategoryName] = useState('');
  const [showNewCategory, setShowNewCategory] = useState(false);

  const summary = useMemo(() => computeExpenseSummary(categories), [categories]);

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        router.refresh();
      }
    });
  };

  const saveItemField = (itemId: string, input: Partial<ExpenseItemFormInput>) => {
    run(() => updateExpenseItemAction(slug, itemId, input));
  };

  const downloadCsv = () => {
    const csv = buildExpenseCsv(categories);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-expenses.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Wallet className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Budget &amp; P&amp;L
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Track expenses against budget and see net and margin alongside
            sponsorship and ticket revenue. Print this page for a PDF copy.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={downloadCsv}
            className="flex items-center gap-2 rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-gray-300 hover:bg-gray-700"
          >
            <Download className="h-4 w-4" aria-hidden={true} />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => setShowNewCategory((v) => !v)}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-4 w-4" aria-hidden={true} />
            Add category
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      <PnlPanel pnl={pnl} />

      {showNewCategory && (
        <form
          className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-700 bg-gray-800/60 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newCategoryName.trim();
            if (!name) return;
            setNewCategoryName('');
            setShowNewCategory(false);
            run(() =>
              createExpenseCategoryAction(slug, eventId, {
                name,
                displayOrder: categories.length,
              })
            );
          }}
        >
          <input
            autoFocus
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            placeholder="Category name (e.g. Venue, Food & Beverage)"
            className="min-w-64 flex-1 rounded border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-200 focus:border-blue-500 focus:outline-none"
            aria-label="New category name"
          />
          <button
            type="submit"
            disabled={isPending || !newCategoryName.trim()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            Create
          </button>
        </form>
      )}

      <div className="rounded-xl border border-gray-700 bg-gray-800/60 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-700 text-left text-xs text-gray-400">
              <th className="px-4 py-3 font-medium min-w-56">Description</th>
              <th className="px-4 py-3 font-medium min-w-44">Vendor</th>
              <th className="px-4 py-3 font-medium text-right w-28">Quoted</th>
              <th className="px-4 py-3 font-medium text-right w-28">Budgeted</th>
              <th className="px-4 py-3 font-medium text-right w-28">Actual</th>
              <th className="px-4 py-3 font-medium text-right w-28">Variance</th>
              <th className="px-4 py-3 font-medium text-center w-16">Paid</th>
              <th className="px-4 py-3 font-medium w-36">Date</th>
              <th className="px-4 py-3 font-medium w-12">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {categories.map((category) => {
              const subtotal = summary.categories.find(
                (c) => c.categoryId === category.id
              );
              const isCollapsed = collapsed[category.id] === true;
              return (
                <CategorySection
                  key={category.id}
                  slug={slug}
                  category={category}
                  vendors={vendors}
                  subtotal={subtotal}
                  collapsed={isCollapsed}
                  onToggle={() =>
                    setCollapsed((prev) => ({
                      ...prev,
                      [category.id]: !isCollapsed,
                    }))
                  }
                  isPending={isPending}
                  run={run}
                  saveItemField={saveItemField}
                />
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-gray-600 bg-gray-900/60 font-semibold text-white">
              <td className="px-4 py-3" colSpan={3}>
                Total
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                {formatUsd(summary.totals.budgetedCents)}
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                {formatUsd(summary.totals.actualCents)}
              </td>
              <td
                className={`px-4 py-3 text-right tabular-nums ${
                  summary.totals.varianceCents > 0
                    ? 'text-red-400'
                    : 'text-emerald-400'
                }`}
              >
                {formatUsd(summary.totals.varianceCents)}
              </td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
        {categories.length === 0 && (
          <p className="p-8 text-center text-gray-400 text-sm">
            No expense categories yet. Add a category, or run
            <code className="mx-1 rounded bg-gray-900 px-1.5 py-0.5 text-xs">
              npx tsx scripts/seed-expenses.ts {slug} --apply
            </code>
            to load a sample budget estimate for this event.
          </p>
        )}
      </div>

      <p className="text-xs text-gray-500">
        Amounts are USD. <strong className="font-medium text-gray-400">Quoted</strong>{' '}
        comes from the linked vendor quote;{' '}
        <strong className="font-medium text-gray-400">Actual</strong> is what was
        incurred on this line. Variance = actual − budgeted over lines with an
        actual recorded (red = over budget). Unpaid tracks actuals not yet paid
        plus budgeted amounts not yet incurred.
      </p>
    </div>
  );
}

// ─── Category section ─────────────────────────────────────

interface CategorySectionProps {
  slug: string;
  category: CategoryRow;
  vendors: VendorOption[];
  subtotal?: {
    budgetedCents: number;
    actualCents: number;
    varianceCents: number;
  };
  collapsed: boolean;
  onToggle: () => void;
  isPending: boolean;
  run: (fn: () => Promise<{ success: boolean; error?: string }>) => void;
  saveItemField: (itemId: string, input: Partial<ExpenseItemFormInput>) => void;
}

function CategorySection({
  slug,
  category,
  vendors,
  subtotal,
  collapsed,
  onToggle,
  isPending,
  run,
  saveItemField,
}: CategorySectionProps) {
  const [nameDraft, setNameDraft] = useState<string | null>(null);

  const saveName = () => {
    const name = nameDraft?.trim();
    setNameDraft(null);
    if (!name || name === category.name) return;
    run(() => updateExpenseCategoryAction(slug, category.id, { name }));
  };

  return (
    <>
      <tr className="border-b border-gray-700 bg-gray-900/40">
        <td className="px-2 py-2" colSpan={3}>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggle}
              className="flex h-8 w-8 items-center justify-center rounded text-gray-400 hover:text-gray-200"
              aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${category.name}`}
              aria-expanded={!collapsed}
            >
              {collapsed ? (
                <ChevronRight className="h-4 w-4" aria-hidden={true} />
              ) : (
                <ChevronDown className="h-4 w-4" aria-hidden={true} />
              )}
            </button>
            <input
              value={nameDraft ?? category.name}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setNameDraft(null);
              }}
              className="rounded border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-white hover:border-gray-700 focus:border-blue-500 focus:bg-gray-900 focus:outline-none"
              aria-label={`Category name: ${category.name}`}
            />
            <span className="text-xs text-gray-500">
              {category.items.length} item{category.items.length === 1 ? '' : 's'}
            </span>
          </div>
        </td>
        <td className="px-4 py-2 text-right text-sm font-medium text-gray-300 tabular-nums">
          {subtotal ? formatUsd(subtotal.budgetedCents) : ''}
        </td>
        <td className="px-4 py-2 text-right text-sm font-medium text-gray-300 tabular-nums">
          {subtotal ? formatUsd(subtotal.actualCents) : ''}
        </td>
        <td
          className={`px-4 py-2 text-right text-sm font-medium tabular-nums ${
            (subtotal?.varianceCents ?? 0) > 0 ? 'text-red-400' : 'text-emerald-400'
          }`}
        >
          {subtotal ? formatUsd(subtotal.varianceCents) : ''}
        </td>
        <td />
        <td className="px-2 py-2">
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              run(() =>
                createExpenseItemAction(slug, category.id, {
                  description: 'New line item',
                  displayOrder: category.items.length,
                })
              )
            }
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-blue-400 hover:bg-gray-800"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden={true} />
            Line
          </button>
        </td>
        <td className="px-2 py-2">
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              if (
                window.confirm(
                  `Delete category "${category.name}" and its ${category.items.length} line item(s)?`
                )
              ) {
                run(() => deleteExpenseCategoryAction(slug, category.id));
              }
            }}
            className="flex h-8 w-8 items-center justify-center rounded text-gray-500 hover:text-red-400"
            aria-label={`Delete category ${category.name}`}
          >
            <Trash2 className="h-4 w-4" aria-hidden={true} />
          </button>
        </td>
      </tr>
      {!collapsed &&
        category.items.map((item) => (
          <ItemRowView
            key={item.id}
            slug={slug}
            item={item}
            vendors={vendors}
            isPending={isPending}
            run={run}
            saveItemField={saveItemField}
          />
        ))}
    </>
  );
}

// ─── Line item row ────────────────────────────────────────

interface ItemRowViewProps {
  slug: string;
  item: ItemRow;
  vendors: VendorOption[];
  isPending: boolean;
  run: (fn: () => Promise<{ success: boolean; error?: string }>) => void;
  saveItemField: (itemId: string, input: Partial<ExpenseItemFormInput>) => void;
}

function ItemRowView({
  slug,
  item,
  vendors,
  isPending,
  run,
  saveItemField,
}: ItemRowViewProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [showVendorDetails, setShowVendorDetails] = useState(false);

  const draft = (field: string, fallback: string) => drafts[field] ?? fallback;
  const setDraft = (field: string, value: string) =>
    setDrafts((prev) => ({ ...prev, [field]: value }));
  const clearDraft = (field: string) =>
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });

  const saveText = (field: 'description' | 'vendor', current: string) => {
    const value = drafts[field];
    clearDraft(field);
    if (value === undefined || value === current) return;
    if (field === 'description' && !value.trim()) return;
    saveItemField(item.id, { [field]: field === 'vendor' ? value || null : value.trim() });
  };

  const saveMoney = (field: 'budgetedCents' | 'actualCents') => {
    const raw = drafts[field];
    clearDraft(field);
    if (raw === undefined) return;
    const cents = parseDollars(raw);
    if (field === 'budgetedCents') {
      if (cents == null || cents === item.budgetedCents) return;
      saveItemField(item.id, { budgetedCents: cents });
    } else {
      // Empty actual = clear back to "not yet incurred".
      if (raw.trim() === '' && item.actualCents != null) {
        saveItemField(item.id, { actualCents: null });
        return;
      }
      if (cents == null || cents === item.actualCents) return;
      saveItemField(item.id, { actualCents: cents });
    }
  };

  const variance =
    item.actualCents == null ? null : item.actualCents - item.budgetedCents;

  const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
  };

  const displayName = resolveExpenseVendorName(item);
  const linkedVendor =
    item.vendorRecord ??
    (item.vendorId ? vendors.find((v) => v.id === item.vendorId) ?? null : null);
  const quotedCents = linkedVendor?.quoteAmountCents ?? null;

  return (
    <tr className="border-b border-gray-800 last:border-0 hover:bg-gray-800/40">
      <td className="px-4 py-1">
        <input
          value={draft('description', item.description)}
          onChange={(e) => setDraft('description', e.target.value)}
          onBlur={() => saveText('description', item.description)}
          onKeyDown={blurOnEnter}
          className={cellInput}
          aria-label={`Description for ${item.description}`}
        />
      </td>
      <td className="px-4 py-1">
        <div className="space-y-1">
          <div className="flex items-center gap-1">
            <select
              value={item.vendorId ?? ''}
              disabled={isPending}
              onChange={(e) => {
                const next = e.target.value || null;
                const selected = next
                  ? vendors.find((v) => v.id === next)
                  : null;
                // Keep legacy free-text in sync when linking a structured vendor;
                // do not clear it when unlinking.
                saveItemField(item.id, {
                  vendorId: next,
                  ...(selected ? { vendor: selected.name } : {}),
                });
              }}
              className={`${cellInput} min-w-0 flex-1`}
              aria-label={`Linked vendor for ${item.description}`}
            >
              <option value="">No linked vendor</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            {linkedVendor && (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setShowVendorDetails((v) => !v)}
                  className="flex h-8 w-8 items-center justify-center rounded text-gray-400 hover:text-blue-400"
                  aria-label={`Vendor details for ${linkedVendor.name}`}
                  aria-expanded={showVendorDetails}
                >
                  <Info className="h-3.5 w-3.5" aria-hidden={true} />
                </button>
                {showVendorDetails && (
                  <div
                    className="absolute right-0 z-20 mt-1 w-64 rounded-lg border border-gray-600 bg-gray-900 p-3 text-xs text-gray-300 shadow-xl"
                    role="dialog"
                    aria-label={`${linkedVendor.name} contact and quote`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-white">{linkedVendor.name}</p>
                      <button
                        type="button"
                        onClick={() => setShowVendorDetails(false)}
                        className="text-gray-500 hover:text-gray-300"
                        aria-label="Close vendor details"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden={true} />
                      </button>
                    </div>
                    <dl className="mt-2 space-y-1">
                      {linkedVendor.contactName && (
                        <div>
                          <dt className="text-gray-500">Contact</dt>
                          <dd>{linkedVendor.contactName}</dd>
                        </div>
                      )}
                      {linkedVendor.contactEmail && (
                        <div>
                          <dt className="text-gray-500">Email</dt>
                          <dd>
                            <a
                              href={`mailto:${linkedVendor.contactEmail}`}
                              className="text-blue-400 hover:text-blue-300"
                            >
                              {linkedVendor.contactEmail}
                            </a>
                          </dd>
                        </div>
                      )}
                      {linkedVendor.contactPhone && (
                        <div>
                          <dt className="text-gray-500">Phone</dt>
                          <dd>{linkedVendor.contactPhone}</dd>
                        </div>
                      )}
                      {linkedVendor.quoteAmountCents != null && (
                        <div>
                          <dt className="text-gray-500">Quoted</dt>
                          <dd className="tabular-nums">
                            {formatUsd(linkedVendor.quoteAmountCents)}
                          </dd>
                        </div>
                      )}
                      {linkedVendor.quoteReference && (
                        <div>
                          <dt className="text-gray-500">Quote ref</dt>
                          <dd>{linkedVendor.quoteReference}</dd>
                        </div>
                      )}
                    </dl>
                    <div className="mt-2 flex flex-wrap gap-2 border-t border-gray-700 pt-2">
                      <a
                        href={`/organizer/events/${slug}/vendors`}
                        className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
                      >
                        Manage vendors
                        <ExternalLink className="h-3 w-3" aria-hidden={true} />
                      </a>
                      {linkedVendor.quoteUrl && (
                        <a
                          href={linkedVendor.quoteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
                        >
                          Quote doc
                          <ExternalLink className="h-3 w-3" aria-hidden={true} />
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          {/* Legacy free-text remains editable and is still written on save. */}
          <input
            value={draft('vendor', item.vendor ?? '')}
            onChange={(e) => setDraft('vendor', e.target.value)}
            onBlur={() => saveText('vendor', item.vendor ?? '')}
            onKeyDown={blurOnEnter}
            placeholder={displayName && item.vendorId ? displayName : 'Free-text vendor'}
            className={`${cellInput} text-xs text-gray-400`}
            aria-label={`Legacy free-text vendor for ${item.description}`}
          />
        </div>
      </td>
      <td className="px-4 py-1 text-right text-sm tabular-nums text-gray-400">
        {quotedCents != null ? (
          <span title="Vendor quote (distinct from Actual)">
            {formatUsd(quotedCents)}
          </span>
        ) : (
          <span className="text-gray-600">—</span>
        )}
      </td>
      <td className="px-4 py-1">
        <input
          inputMode="decimal"
          value={draft('budgetedCents', centsToInput(item.budgetedCents))}
          onChange={(e) => setDraft('budgetedCents', e.target.value)}
          onBlur={() => saveMoney('budgetedCents')}
          onKeyDown={blurOnEnter}
          className={moneyInput}
          aria-label={`Budgeted amount for ${item.description}`}
        />
      </td>
      <td className="px-4 py-1">
        <input
          inputMode="decimal"
          value={draft('actualCents', centsToInput(item.actualCents))}
          onChange={(e) => setDraft('actualCents', e.target.value)}
          onBlur={() => saveMoney('actualCents')}
          onKeyDown={blurOnEnter}
          placeholder="—"
          className={moneyInput}
          aria-label={`Actual amount for ${item.description}`}
        />
      </td>
      <td
        className={`px-4 py-1 text-right text-sm tabular-nums ${
          variance == null
            ? 'text-gray-600'
            : variance > 0
              ? 'text-red-400'
              : 'text-emerald-400'
        }`}
      >
        {variance == null ? '—' : formatUsd(variance)}
      </td>
      <td className="px-4 py-1 text-center">
        <input
          type="checkbox"
          checked={item.paid}
          disabled={isPending}
          onChange={(e) => saveItemField(item.id, { paid: e.target.checked })}
          className="h-4 w-4 rounded border-gray-600 bg-gray-900 accent-blue-600"
          aria-label={`Paid status for ${item.description}`}
        />
      </td>
      <td className="px-4 py-1">
        <input
          type="date"
          value={item.incurredOn ?? ''}
          disabled={isPending}
          onChange={(e) =>
            saveItemField(item.id, { incurredOn: e.target.value || null })
          }
          className={`${cellInput} [color-scheme:dark]`}
          aria-label={`Date for ${item.description}`}
        />
      </td>
      <td className="px-2 py-1" colSpan={2}>
        <button
          type="button"
          disabled={isPending}
          onClick={() => {
            if (window.confirm(`Delete line "${item.description}"?`)) {
              run(() => deleteExpenseItemAction(slug, item.id));
            }
          }}
          className="flex h-8 w-8 items-center justify-center rounded text-gray-600 hover:text-red-400"
          aria-label={`Delete ${item.description}`}
        >
          <Trash2 className="h-4 w-4" aria-hidden={true} />
        </button>
      </td>
    </tr>
  );
}

// ─── P&L panel ────────────────────────────────────────────

function PnlPanel({ pnl }: { pnl: PnlStatement }) {
  const pct = (value: number | null) =>
    value == null ? '—' : `${Math.round(value * 1000) / 10}%`;
  const netClass = (cents: number) =>
    cents >= 0 ? 'text-emerald-400' : 'text-red-400';

  const rows: Array<{
    label: string;
    plan: number;
    actual: number;
    isExpense?: boolean;
  }> = [
    {
      label: 'Sponsorship revenue',
      plan: pnl.sponsorship.planCents,
      actual: pnl.sponsorship.actualCents,
    },
    {
      label: 'Ticket revenue',
      plan: pnl.tickets.planCents,
      actual: pnl.tickets.actualCents,
    },
    {
      label: 'Expenses',
      plan: pnl.expenses.budgetedCents,
      actual: pnl.expenses.actualCents,
      isExpense: true,
    },
  ];

  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4">
      <h2 className="text-sm font-semibold text-white">
        P&amp;L — plan vs actual
      </h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <PnlKpi
          label="Net (plan)"
          value={formatUsd(pnl.net.planCents)}
          valueClass={netClass(pnl.net.planCents)}
          hint={`Margin ${pct(pnl.margin.plan)}`}
        />
        <PnlKpi
          label="Net (actual)"
          value={formatUsd(pnl.net.actualCents)}
          valueClass={netClass(pnl.net.actualCents)}
          hint={`Margin ${pct(pnl.margin.actual)}`}
        />
        <PnlKpi
          label="Revenue (plan / actual)"
          value={`${formatUsd(pnl.revenue.planCents)} / ${formatUsd(pnl.revenue.actualCents)}`}
        />
        <PnlKpi
          label="Expenses (budget / actual)"
          value={`${formatUsd(pnl.expenses.budgetedCents)} / ${formatUsd(pnl.expenses.actualCents)}`}
        />
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-700 text-left text-xs text-gray-400">
              <th className="px-3 py-2 font-medium">Stream</th>
              <th className="px-3 py-2 font-medium text-right">Plan</th>
              <th className="px-3 py-2 font-medium text-right">Actual</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-b border-gray-800 last:border-0">
                <td className="px-3 py-2 text-gray-300">{row.label}</td>
                <td className="px-3 py-2 text-right tabular-nums text-gray-200">
                  {row.isExpense ? '−' : ''}
                  {formatUsd(row.plan)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-gray-200">
                  {row.isExpense ? '−' : ''}
                  {formatUsd(row.actual)}
                </td>
              </tr>
            ))}
            <tr className="font-semibold text-white">
              <td className="px-3 py-2">Net</td>
              <td className={`px-3 py-2 text-right tabular-nums ${netClass(pnl.net.planCents)}`}>
                {formatUsd(pnl.net.planCents)}
              </td>
              <td className={`px-3 py-2 text-right tabular-nums ${netClass(pnl.net.actualCents)}`}>
                {formatUsd(pnl.net.actualCents)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">
        Sponsorship plan is the committed pipeline from the Inventory &amp;
        Revenue tracker; actual counts sponsors marked paid (plus paid
        add-ons). Ticket plan is price × capacity across sellable ticket
        types; actual is collected Stripe and invoiced revenue.
      </p>
    </div>
  );
}

function PnlKpi({
  label,
  value,
  valueClass,
  hint,
}: {
  label: string;
  value: string;
  valueClass?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-900/60 px-4 py-3">
      <p className="text-xs text-gray-400">{label}</p>
      <p className={`mt-1 text-lg font-semibold tabular-nums ${valueClass ?? 'text-white'}`}>
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-gray-500">{hint}</p>}
    </div>
  );
}
