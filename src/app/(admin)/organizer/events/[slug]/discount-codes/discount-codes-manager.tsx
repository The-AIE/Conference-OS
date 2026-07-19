'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import type {
  DiscountCodeListRow,
  PaginatedResult,
} from '@/lib/ticketing-data';
import type { DiscountCodeQuery } from '@/lib/ticketing-query';
import { createDiscountCode, deleteDiscountCode } from '../tickets/actions';
import {
  formatCurrency,
  Pagination,
  SortableHeader,
} from '../ticketing-ui';

interface DiscountFormData {
  code: string;
  discountPercent: string;
  discountAmount: string;
  maxUses: string;
  expiresAt: string;
}

const EMPTY_FORM: DiscountFormData = {
  code: '',
  discountPercent: '',
  discountAmount: '',
  maxUses: '',
  expiresAt: '',
};

export default function DiscountCodesManagerClient({
  event,
  slug,
  page,
  query,
}: {
  event: { id: string; name: string };
  slug: string;
  page: PaginatedResult<DiscountCodeListRow>;
  query: DiscountCodeQuery;
}) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<DiscountFormData>(EMPTY_FORM);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const basePath = `/organizer/events/${slug}/discount-codes`;
  const queryValues = {
    sort: query.sort,
    direction: query.direction,
    search: query.search || undefined,
    codeId: query.codeId,
  };

  const createCode = async (event_: React.FormEvent) => {
    event_.preventDefault();
    setIsLoading(true);
    setError(null);
    const discountPercent = form.discountPercent
      ? Number.parseInt(form.discountPercent, 10)
      : undefined;
    const discountAmount = form.discountAmount
      ? Math.round(Number.parseFloat(form.discountAmount) * 100)
      : undefined;
    if (discountPercent === undefined && discountAmount === undefined) {
      setError('Enter either a discount percent or discount amount');
      setIsLoading(false);
      return;
    }

    try {
      const result = await createDiscountCode({
        eventId: event.id,
        code: form.code.toUpperCase(),
        discountPercent,
        discountAmount,
        maxUses: form.maxUses ? Number.parseInt(form.maxUses, 10) : undefined,
        expiresAt: form.expiresAt ? new Date(form.expiresAt) : undefined,
      });
      if (result.error) {
        setError(result.error);
      } else {
        setForm(EMPTY_FORM);
        setShowForm(false);
        router.refresh();
      }
    } catch {
      setError('Failed to create discount code');
    } finally {
      setIsLoading(false);
    }
  };

  const removeCode = async (codeId: string) => {
    if (!window.confirm('Are you sure? This cannot be undone.')) return;
    setIsLoading(true);
    setError(null);
    try {
      const result = await deleteDiscountCode(codeId);
      if (result.error) setError(result.error);
      else router.refresh();
    } catch {
      setError('Failed to delete discount code');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <section>
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Discount codes</h2>
          <p className="text-sm text-gray-400">
            Completed uses and active checkout holds are shown separately. Revenue uses immutable payment and order snapshots; known discount is a lower bound because legacy and zero-dollar records can be unavailable.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setForm(EMPTY_FORM);
            setShowForm((current) => !current);
          }}
          disabled={isLoading}
          className="flex items-center gap-2 rounded bg-green-600 px-4 py-2 hover:bg-green-700 disabled:bg-gray-600"
        >
          <Plus size={20} /> Create code
        </button>
      </div>

      {error && (
        <div role="alert" className="mb-6 rounded border border-red-700 bg-red-900 px-4 py-3 text-red-100">
          {error}
        </div>
      )}

      {query.codeId && (
        <div className="mb-5 flex items-center justify-between gap-3 rounded border border-blue-800 bg-blue-950 px-4 py-3 text-sm">
          <p>Showing the code selected from a registration.</p>
          <Link href={basePath} className="text-blue-300 hover:text-blue-200">Show all codes</Link>
        </div>
      )}

      {showForm && (
        <form onSubmit={createCode} className="mb-6 rounded-lg border border-gray-700 bg-gray-800 p-6">
          <div className="mb-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm font-medium">
              Code *
              <input required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} className="mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 font-mono" />
            </label>
            <label className="text-sm font-medium">
              Max uses
              <input min="1" type="number" value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: e.target.value })} className="mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2" />
            </label>
            <label className="text-sm font-medium">
              Discount percent
              <input min="0" max="100" type="number" value={form.discountPercent} onChange={(e) => setForm({ ...form, discountPercent: e.target.value, discountAmount: e.target.value ? '' : form.discountAmount })} className="mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2" />
            </label>
            <label className="text-sm font-medium">
              Discount amount (USD)
              <input min="0" step="0.01" type="number" value={form.discountAmount} onChange={(e) => setForm({ ...form, discountAmount: e.target.value, discountPercent: e.target.value ? '' : form.discountPercent })} className="mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2" />
            </label>
            <label className="text-sm font-medium">
              Expires
              <input type="date" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} className="mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2" />
            </label>
          </div>
          <div className="flex gap-2">
            <button disabled={isLoading} className="rounded bg-green-600 px-4 py-2 hover:bg-green-700 disabled:bg-gray-600">Create code</button>
            <button type="button" onClick={() => setShowForm(false)} className="rounded bg-gray-700 px-4 py-2 hover:bg-gray-600">Cancel</button>
          </div>
        </form>
      )}

      <form action={basePath} className="mb-5 flex gap-3">
        <input type="hidden" name="sort" value={query.sort} />
        <input type="hidden" name="direction" value={query.direction} />
        <label className="relative min-w-64 flex-1">
          <span className="sr-only">Search discount codes</span>
          <Search size={20} className="absolute left-3 top-2.5 text-gray-500" />
          <input type="search" name="search" defaultValue={query.search} placeholder="Search codes..." className="w-full rounded border border-gray-700 bg-gray-800 px-10 py-2 text-white focus:border-blue-500 focus:outline-none" />
        </label>
        <button className="rounded bg-blue-600 px-4 py-2 hover:bg-blue-700">Search</button>
      </form>

      <div className="overflow-x-auto rounded border border-gray-700">
        <table className="w-full">
          <thead className="bg-gray-800"><tr>
            <SortableHeader label="Code" field="code" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
            <th className="px-4 py-3 text-left font-semibold">Discount</th>
            <SortableHeader label="Uses" field="uses" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
            <SortableHeader label="Revenue impact" field="revenue" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
            <SortableHeader label="Expires" field="expiry" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
            <SortableHeader label="Created" field="created" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
            <th className="px-4 py-3 text-left font-semibold">Actions</th>
          </tr></thead>
          <tbody>
            {page.rows.map((code) => (
              <tr key={code.id} className="border-t border-gray-700">
                <td className="px-4 py-3 font-mono">{code.code}</td>
                <td className="px-4 py-3">{code.discountPercent !== null ? `${code.discountPercent}%` : code.discountAmount !== null ? formatCurrency(code.discountAmount) : '—'}</td>
                <td className="px-4 py-3">
                  <Link className="text-blue-400 hover:text-blue-300" href={`/organizer/events/${slug}/registrations?codeId=${encodeURIComponent(code.id)}`}>
                    {code.completedUseCount.toLocaleString()} completed
                  </Link>
                  {code.activeHoldCount > 0 && (
                    <span className="mt-1 block text-sm text-yellow-300">
                      + {code.activeHoldCount.toLocaleString()} active {code.activeHoldCount === 1 ? 'hold' : 'holds'}
                    </span>
                  )}
                  {code.maxUses !== null && (
                    <span className="mt-1 block text-xs text-gray-400">
                      {(
                        code.completedUseCount + code.activeHoldCount
                      ).toLocaleString()} / {code.maxUses.toLocaleString()} capacity
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-sm">
                  <span className="block">
                    {formatCurrency(code.revenueCents)} recorded revenue
                  </span>
                  <span className="block text-gray-400">
                    At least {formatCurrency(code.revenueForgoneLowerBoundCents)} discounted
                  </span>
                  {code.revenueUnavailableCount > 0 && (
                    <span className="mt-1 block text-xs text-yellow-300">
                      {code.revenueUnavailableCount.toLocaleString()} historical revenue {code.revenueUnavailableCount === 1 ? 'amount' : 'amounts'} unavailable
                    </span>
                  )}
                  {code.discountBasisUnavailableCount > 0 && (
                    <span className="mt-1 block text-xs text-yellow-300">
                      {code.discountBasisUnavailableCount.toLocaleString()} discount {code.discountBasisUnavailableCount === 1 ? 'basis' : 'bases'} unavailable
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-sm">{code.expiresAt ? new Date(code.expiresAt).toLocaleDateString() : '—'}</td>
                <td className="px-4 py-3 text-sm">{new Date(code.createdAt).toLocaleDateString()}</td>
                <td className="px-4 py-3"><button type="button" aria-label={`Delete ${code.code}`} onClick={() => removeCode(code.id)} disabled={isLoading || code.hasLinkedRecords} title={code.hasLinkedRecords ? 'Codes linked to registrations, scholarship applications, or group orders cannot be deleted' : undefined} className="text-red-400 hover:text-red-300 disabled:text-gray-600"><Trash2 size={16} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {page.rows.length === 0 && <p className="p-8 text-center text-gray-400">No discount codes match these filters.</p>}
      </div>
      <Pagination page={page.page} totalPages={page.totalPages} total={page.total} itemLabel="discount codes" basePath={basePath} query={queryValues} />
    </section>
  );
}
