'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Building2,
  ExternalLink,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { formatUsd } from '@/lib/expenses-core';
import {
  centsToInput,
  dollarsToCents,
  type VendorFormInput,
} from '@/lib/vendors-core';
import {
  createVendorAction,
  updateVendorAction,
  deleteVendorAction,
} from './actions';

export interface VendorRow {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  quoteAmountCents: number | null;
  quoteReference: string | null;
  quoteUrl: string | null;
  notes: string | null;
  expenseCount: number;
}

interface VendorFormState {
  name: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  website: string;
  quoteAmount: string;
  quoteReference: string;
  quoteUrl: string;
  notes: string;
}

const EMPTY_FORM: VendorFormState = {
  name: '',
  contactName: '',
  contactEmail: '',
  contactPhone: '',
  website: '',
  quoteAmount: '',
  quoteReference: '',
  quoteUrl: '',
  notes: '',
};

function vendorToForm(v: VendorRow): VendorFormState {
  return {
    name: v.name,
    contactName: v.contactName ?? '',
    contactEmail: v.contactEmail ?? '',
    contactPhone: v.contactPhone ?? '',
    website: v.website ?? '',
    quoteAmount: centsToInput(v.quoteAmountCents),
    quoteReference: v.quoteReference ?? '',
    quoteUrl: v.quoteUrl ?? '',
    notes: v.notes ?? '',
  };
}

function formToInput(form: VendorFormState): VendorFormInput {
  const quoteRaw = form.quoteAmount.trim();
  let quoteAmountCents: number | null = null;
  if (quoteRaw !== '') {
    quoteAmountCents = dollarsToCents(quoteRaw);
  }
  return {
    name: form.name,
    contactName: form.contactName || null,
    contactEmail: form.contactEmail || null,
    contactPhone: form.contactPhone || null,
    website: form.website || null,
    quoteAmountCents,
    quoteReference: form.quoteReference || null,
    quoteUrl: form.quoteUrl || null,
    notes: form.notes || null,
  };
}

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

export default function VendorsManager({
  eventId,
  slug,
  eventName,
  vendors,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  vendors: VendorRow[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<VendorFormState>(EMPTY_FORM);

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        setShowForm(false);
        setEditingId(null);
        setForm(EMPTY_FORM);
        router.refresh();
      }
    });
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
    setError(null);
  };

  const openEdit = (vendor: VendorRow) => {
    setEditingId(vendor.id);
    setForm(vendorToForm(vendor));
    setShowForm(true);
    setError(null);
  };

  const submitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('Vendor name is required');
      return;
    }
    if (form.quoteAmount.trim() !== '' && dollarsToCents(form.quoteAmount) == null) {
      setError('Quote amount must be a valid non-negative dollar amount');
      return;
    }
    const input = formToInput(form);
    if (editingId) {
      run(() => updateVendorAction(slug, editingId, input));
    } else {
      run(() => createVendorAction(slug, eventId, input));
    }
  };

  const removeVendor = (vendor: VendorRow) => {
    const linked =
      vendor.expenseCount > 0
        ? ` This vendor is linked to ${vendor.expenseCount} expense line(s); those links will be cleared.`
        : '';
    if (!window.confirm(`Delete vendor "${vendor.name}"?${linked}`)) {
      return;
    }
    run(() => deleteVendorAction(slug, vendor.id));
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Building2 className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Vendors
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Manage vendor contacts and quotes for {eventName}. Link vendors to
            expense lines from Budget so Quoted and Actual stay distinct.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-4 w-4" aria-hidden={true} />
          Add vendor
        </button>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {showForm && (
        <form
          onSubmit={submitForm}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">
              {editingId ? 'Edit vendor' : 'New vendor'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
                setForm(EMPTY_FORM);
              }}
              className="text-gray-400 hover:text-gray-200"
              aria-label="Close form"
            >
              <X className="h-4 w-4" aria-hidden={true} />
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-xs text-gray-400 sm:col-span-2">
              Name *
              <input
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className={fieldClass}
                autoFocus
              />
            </label>
            <label className="block text-xs text-gray-400">
              Contact name
              <input
                value={form.contactName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, contactName: e.target.value }))
                }
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-400">
              Contact email
              <input
                type="email"
                value={form.contactEmail}
                onChange={(e) =>
                  setForm((f) => ({ ...f, contactEmail: e.target.value }))
                }
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-400">
              Contact phone
              <input
                type="tel"
                value={form.contactPhone}
                onChange={(e) =>
                  setForm((f) => ({ ...f, contactPhone: e.target.value }))
                }
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-400">
              Website
              <input
                type="url"
                value={form.website}
                onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))}
                placeholder="https://"
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-400">
              Quoted amount (USD)
              <input
                inputMode="decimal"
                value={form.quoteAmount}
                onChange={(e) =>
                  setForm((f) => ({ ...f, quoteAmount: e.target.value }))
                }
                placeholder="0.00"
                className={`${fieldClass} tabular-nums`}
              />
            </label>
            <label className="block text-xs text-gray-400">
              Quote reference
              <input
                value={form.quoteReference}
                onChange={(e) =>
                  setForm((f) => ({ ...f, quoteReference: e.target.value }))
                }
                placeholder="Quote #"
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-400 sm:col-span-2">
              Quote URL
              <input
                type="url"
                value={form.quoteUrl}
                onChange={(e) =>
                  setForm((f) => ({ ...f, quoteUrl: e.target.value }))
                }
                placeholder="https://"
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-400 sm:col-span-2">
              Notes
              <textarea
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                rows={3}
                className={fieldClass}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isPending || !form.name.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {editingId ? 'Save changes' : 'Create vendor'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
                setForm(EMPTY_FORM);
              }}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-600"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="rounded-xl border border-gray-700 bg-gray-800/60 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-700 text-left text-xs text-gray-400">
              <th className="px-4 py-3 font-medium">Vendor</th>
              <th className="px-4 py-3 font-medium">Contact</th>
              <th className="px-4 py-3 font-medium text-right">Quoted</th>
              <th className="px-4 py-3 font-medium">Quote ref</th>
              <th className="px-4 py-3 font-medium text-center">Expenses</th>
              <th className="px-4 py-3 font-medium w-24">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {vendors.map((vendor) => (
              <tr
                key={vendor.id}
                className="border-b border-gray-800 last:border-0 hover:bg-gray-800/40"
              >
                <td className="px-4 py-3">
                  <div className="font-medium text-white">{vendor.name}</div>
                  {vendor.website && (
                    <a
                      href={vendor.website}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-0.5 inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                    >
                      Website
                      <ExternalLink className="h-3 w-3" aria-hidden={true} />
                    </a>
                  )}
                  {vendor.notes && (
                    <p className="mt-1 text-xs text-gray-500 line-clamp-2">
                      {vendor.notes}
                    </p>
                  )}
                </td>
                <td className="px-4 py-3 text-gray-300">
                  {vendor.contactName || vendor.contactEmail || vendor.contactPhone ? (
                    <div className="space-y-0.5">
                      {vendor.contactName && (
                        <div>{vendor.contactName}</div>
                      )}
                      {vendor.contactEmail && (
                        <a
                          href={`mailto:${vendor.contactEmail}`}
                          className="block text-xs text-blue-400 hover:text-blue-300"
                        >
                          {vendor.contactEmail}
                        </a>
                      )}
                      {vendor.contactPhone && (
                        <div className="text-xs text-gray-400">
                          {vendor.contactPhone}
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className="text-gray-600">—</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-gray-200">
                  {vendor.quoteAmountCents != null
                    ? formatUsd(vendor.quoteAmountCents)
                    : '—'}
                </td>
                <td className="px-4 py-3 text-gray-300">
                  {vendor.quoteReference || vendor.quoteUrl ? (
                    <div className="space-y-0.5">
                      {vendor.quoteReference && (
                        <div className="text-xs">{vendor.quoteReference}</div>
                      )}
                      {vendor.quoteUrl && (
                        <a
                          href={vendor.quoteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                        >
                          Quote
                          <ExternalLink className="h-3 w-3" aria-hidden={true} />
                        </a>
                      )}
                    </div>
                  ) : (
                    <span className="text-gray-600">—</span>
                  )}
                </td>
                <td className="px-4 py-3 text-center tabular-nums text-gray-400">
                  {vendor.expenseCount}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => openEdit(vendor)}
                      className="flex h-8 w-8 items-center justify-center rounded text-gray-400 hover:text-blue-400"
                      aria-label={`Edit ${vendor.name}`}
                    >
                      <Pencil className="h-4 w-4" aria-hidden={true} />
                    </button>
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => removeVendor(vendor)}
                      className="flex h-8 w-8 items-center justify-center rounded text-gray-500 hover:text-red-400"
                      aria-label={`Delete ${vendor.name}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden={true} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {vendors.length === 0 && (
          <p className="p-8 text-center text-gray-400 text-sm">
            No vendors yet. Add a vendor to track contacts and quotes, then link
            them from Budget expense lines.
          </p>
        )}
      </div>
    </div>
  );
}
