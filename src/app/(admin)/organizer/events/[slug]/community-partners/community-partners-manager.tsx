'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Fragment, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Handshake, Pencil, Plus, Ticket, Trash2, X } from 'lucide-react';
import type { CommunityPartnerRow } from '@/lib/community-partners';
import type { CommunityPartnerFormInput } from '@/lib/community-partners-core';
import PartnerManagePanel, { type PartnerPassesView } from './partner-manage-panel';
import {
  createAllPartnerCodesAction,
  createCommunityPartnerAction,
  updateCommunityPartnerAction,
  deleteCommunityPartnerAction,
  addPartnerContactAction,
  updatePartnerContactAction,
  deletePartnerContactAction,
  setPartnerDiscountCodeAction,
} from './actions';
import type { LinkableDiscountCode } from '@/lib/partner-discount-code-server';
import {
  formatPartnerDiscount,
  type PartnerDiscountCodeView,
} from '@/lib/partner-discount-code';
import { HostedImageField } from '@/components/hosted-image-field';
import OrgPartnerContactsPanel from '@/components/organizer/org-partner-contacts-panel';

interface PartnerFormState {
  name: string;
  logoUrl: string;
  quota: string;
  website: string;
  contactName: string;
  contactEmail: string;
  notes: string;
}

const EMPTY_FORM: PartnerFormState = {
  name: '',
  logoUrl: '',
  quota: '5',
  website: '',
  contactName: '',
  contactEmail: '',
  notes: '',
};

function partnerToForm(p: CommunityPartnerRow): PartnerFormState {
  return {
    name: p.name,
    logoUrl: p.logoUrl ?? '',
    quota: String(p.quota),
    website: p.website ?? '',
    contactName: p.contactName ?? '',
    contactEmail: p.contactEmail ?? '',
    notes: p.notes ?? '',
  };
}

function formToInput(form: PartnerFormState): CommunityPartnerFormInput {
  const quotaNum = Number.parseInt(form.quota, 10);
  return {
    name: form.name,
    logoUrl: form.logoUrl || null,
    quota: Number.isFinite(quotaNum) ? quotaNum : -1,
    website: form.website || null,
    contactName: form.contactName || null,
    contactEmail: form.contactEmail || null,
    notes: form.notes || null,
  };
}

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

export default function CommunityPartnersManager({
  eventId,
  slug,
  eventName,
  partners,
  discountCodes = [],
  codes = {},
  passes = {},
  pagePaths = {},
  publishCode = {},
  publishWarnings = {},
}: {
  eventId: string;
  slug: string;
  eventName: string;
  partners: CommunityPartnerRow[];
  discountCodes?: LinkableDiscountCode[];
  /** Linked code view (usage, status) per EventSponsor id; empty for demo viewers. */
  codes?: Record<string, PartnerDiscountCodeView>;
  /** Staff-pass usage per EventSponsor id. */
  passes?: Record<string, PartnerPassesView>;
  /** Public partner page path per EventSponsor id. */
  pagePaths?: Record<string, string>;
  /** Whether the code goes in the partner page's Register link, per EventSponsor id. */
  publishCode?: Record<string, boolean>;
  /** Organizer warnings for publishing each partner's code, per EventSponsor id. */
  publishWarnings?: Record<string, string[]>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PartnerFormState>(EMPTY_FORM);
  const [contactsOpenId, setContactsOpenId] = useState<string | null>(null);
  const [manageOpenId, setManageOpenId] = useState<string | null>(null);
  const [bulkLines, setBulkLines] = useState<Array<{ name: string; outcome: string }> | null>(
    null
  );
  const missingCodes = partners.filter((p) => !p.discountCodeId).length;

  const handleCreateAllCodes = () => {
    setError(null);
    setBulkLines(null);
    startTransition(async () => {
      const result = await createAllPartnerCodesAction(slug);
      if (!result.success) {
        setError(result.error ?? 'Could not create the codes.');
        return;
      }
      setBulkLines(result.lines ?? []);
      router.refresh();
    });
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setShowForm(true);
  };

  const openEdit = (p: CommunityPartnerRow) => {
    setEditingId(p.id);
    setForm(partnerToForm(p));
    setError(null);
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const input = formToInput(form);
    startTransition(async () => {
      const result = editingId
        ? await updateCommunityPartnerAction(slug, editingId, input)
        : await createCommunityPartnerAction(slug, eventId, input);
      if (!result.success) {
        setError(result.error ?? 'Save failed');
        return;
      }
      closeForm();
      router.refresh();
    });
  };

  const handleDelete = (p: CommunityPartnerRow) => {
    if (
      !window.confirm(
        `Remove community partner “${p.name}”? Their logo is removed from the public site. Scholarship history is preserved if any applications are linked.`
      )
    ) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await deleteCommunityPartnerAction(slug, p.id);
      if (!result.success) {
        setError(result.error ?? 'Delete failed');
        return;
      }
      router.refresh();
    });
  };

  const handleDiscountCodeChange = (p: CommunityPartnerRow, value: string) => {
    if (!p.eventSponsorId) return;
    setError(null);
    startTransition(async () => {
      const result = await setPartnerDiscountCodeAction(slug, p.eventSponsorId, value || null);
      if (!result.success) {
        setError(result.error ?? 'Could not update the discount code');
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Community Partners</h1>
          <p className="mt-1 text-sm text-gray-400">
            Free-tier partners for {eventName}: logo on the public event site and a
            scholarship free-pass quota (via affiliate organizations).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {missingCodes > 0 && (
            <button
              type="button"
              onClick={handleCreateAllCodes}
              disabled={isPending}
              className="inline-flex items-center gap-2 rounded-md border border-gray-600 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 disabled:opacity-50"
            >
              <Ticket className="h-4 w-4" aria-hidden />
              Create 25% codes for {missingCodes} partner{missingCodes === 1 ? '' : 's'}
            </button>
          )}
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Add partner
          </button>
        </div>
      </div>

      {bulkLines && (
        <div
          role="status"
          className="rounded-md border border-gray-700 bg-gray-900/60 px-4 py-3 text-sm text-gray-200"
        >
          <ul className="space-y-1">
            {bulkLines.map((line) => (
              <li key={line.name}>
                <span className="font-medium">{line.name}:</span> {line.outcome}
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-800 bg-red-950/50 px-4 py-3 text-sm text-red-200"
        >
          {error}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-lg border border-gray-700 bg-gray-900/60 p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white">
              {editingId ? 'Edit partner' : 'New community partner'}
            </h2>
            <button
              type="button"
              onClick={closeForm}
              className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
              aria-label="Close form"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm text-gray-300 sm:col-span-2">
              Name <span className="text-red-400">*</span>
              <input
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className={fieldClass}
                placeholder="Meetup, nonprofit, or community org"
              />
            </label>
            <div className="sm:col-span-2">
              <HostedImageField
                eventId={eventId}
                kind="logo"
                id="partner-logo-url"
                label="Logo"
                value={form.logoUrl}
                onChange={(logoUrl) => setForm((f) => ({ ...f, logoUrl }))}
                disabled={isPending}
                inputClassName={fieldClass}
                placeholder="https://…"
              />
            </div>
            <label className="block text-sm text-gray-300">
              Free-pass quota <span className="text-red-400">*</span>
              <input
                required
                type="number"
                min={0}
                step={1}
                value={form.quota}
                onChange={(e) => setForm((f) => ({ ...f, quota: e.target.value }))}
                className={fieldClass}
              />
              <span className="mt-1 block text-xs text-gray-500">
                Scholarship approvals tied to this partner count against the quota.
              </span>
            </label>
            <label className="block text-sm text-gray-300">
              Website
              <input
                type="url"
                value={form.website}
                onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))}
                className={fieldClass}
                placeholder="https://…"
              />
            </label>
            <label className="block text-sm text-gray-300">
              Contact name
              <input
                value={form.contactName}
                onChange={(e) =>
                  setForm((f) => ({ ...f, contactName: e.target.value }))
                }
                className={fieldClass}
              />
            </label>
            <label className="block text-sm text-gray-300">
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
            <label className="block text-sm text-gray-300 sm:col-span-2">
              Notes
              <textarea
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                rows={2}
                className={fieldClass}
              />
            </label>
          </div>

          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isPending}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {isPending ? 'Saving…' : editingId ? 'Save changes' : 'Create partner'}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="rounded-md border border-gray-600 px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {partners.length === 0 && !showForm ? (
        <div className="rounded-lg border border-dashed border-gray-700 bg-gray-900/40 px-6 py-12 text-center">
          <Handshake className="mx-auto h-10 w-10 text-gray-600" aria-hidden />
          <p className="mt-3 text-sm text-gray-400">
            No community partners yet. Add a free-tier partner for logo placement and
            a scholarship free-pass quota.
          </p>
          <button
            type="button"
            onClick={openCreate}
            className="mt-4 inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Add partner
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-700">
          <table className="min-w-full divide-y divide-gray-700 text-sm">
            <thead className="bg-gray-900/80">
              <tr>
                <th scope="col" className="px-4 py-3 text-left font-medium text-gray-300">
                  Partner
                </th>
                <th scope="col" className="px-4 py-3 text-left font-medium text-gray-300">
                  Quota
                </th>
                <th scope="col" className="px-4 py-3 text-left font-medium text-gray-300">
                  Used
                </th>
                <th scope="col" className="px-4 py-3 text-left font-medium text-gray-300">
                  Remaining
                </th>
                <th scope="col" className="px-4 py-3 text-left font-medium text-gray-300">
                  Discount code
                </th>
                <th scope="col" className="px-4 py-3 text-left font-medium text-gray-300">
                  Primary contact
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium text-gray-300">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800 bg-gray-950/40">
              {partners.map((p) => (
                <Fragment key={p.id}>
                <tr>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      {p.logoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.logoUrl}
                          alt=""
                          className="h-8 w-8 rounded object-contain bg-white p-0.5"
                        />
                      ) : (
                        <div className="flex h-8 w-8 items-center justify-center rounded bg-gray-800 text-xs text-gray-400">
                          {p.name.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <div className="font-medium text-white">{p.name}</div>
                        {p.website && (
                          <a
                            href={p.website}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-blue-400 hover:underline"
                          >
                            {p.website.replace(/^https?:\/\//, '')}
                          </a>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-200">{p.quota}</td>
                  <td className="px-4 py-3 text-gray-200">{p.used}</td>
                  <td className="px-4 py-3">
                    <span
                      className={
                        p.remaining === 0
                          ? 'font-medium text-amber-400'
                          : 'text-gray-200'
                      }
                    >
                      {p.remaining}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={p.discountCodeId ?? ''}
                      onChange={(event) => handleDiscountCodeChange(p, event.target.value)}
                      disabled={isPending || !p.eventSponsorId}
                      aria-label={`Discount code for ${p.name}`}
                      className="w-full min-w-[9rem] rounded-md border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
                    >
                      <option value="">None</option>
                      {discountCodes.map((code) => (
                        <option key={code.id} value={code.id}>
                          {code.code} ({formatPartnerDiscount(code)})
                        </option>
                      ))}
                    </select>
                    {discountCodes.length === 0 && (
                      <p className="mt-1 text-xs text-gray-500">Create one below, or under Discount codes.</p>
                    )}
                    <button
                      type="button"
                      onClick={() => setManageOpenId((id) => (id === p.id ? null : p.id))}
                      className="mt-1 block text-xs text-blue-400 hover:underline"
                      aria-expanded={manageOpenId === p.id}
                    >
                      {manageOpenId === p.id ? 'Hide' : 'Code, passes & portal'}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-gray-300">
                    <div className="text-sm">{p.contactName || '—'}</div>
                    <div className="text-xs text-gray-500">{p.contactEmail || ''}</div>
                    <button
                      type="button"
                      onClick={() =>
                        setContactsOpenId((id) => (id === p.id ? null : p.id))
                      }
                      className="mt-1 text-xs text-blue-400 hover:underline"
                    >
                      {contactsOpenId === p.id
                        ? 'Hide contacts'
                        : `Manage contacts (${p.contacts.length})`}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(p)}
                        disabled={isPending}
                        className="rounded p-2 text-gray-400 hover:bg-gray-800 hover:text-white"
                        aria-label={`Edit ${p.name}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(p)}
                        disabled={isPending}
                        className="rounded p-2 text-gray-400 hover:bg-red-950 hover:text-red-300"
                        aria-label={`Delete ${p.name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
                {manageOpenId === p.id && (
                  <tr>
                    <td colSpan={7} className="bg-gray-950/50 px-4 py-4">
                      <PartnerManagePanel
                        slug={slug}
                        partnerId={p.id}
                        partnerName={p.name}
                        eventSponsorId={p.eventSponsorId}
                        code={codes[p.eventSponsorId] ?? null}
                        linked={Boolean(p.discountCodeId)}
                        linkedCodeId={p.discountCodeId}
                        passes={passes[p.eventSponsorId] ?? null}
                        pagePath={pagePaths[p.eventSponsorId] ?? null}
                        publishCode={publishCode[p.eventSponsorId] ?? false}
                        publishWarnings={publishWarnings[p.eventSponsorId] ?? []}
                        primaryContactEmail={
                          p.contacts.find((c) => c.isPrimary)?.email ?? p.contactEmail
                        }
                      />
                    </td>
                  </tr>
                )}
                {contactsOpenId === p.id && (
                  <tr>
                    <td colSpan={7} className="bg-gray-950/50 px-4 py-4">
                      <OrgPartnerContactsPanel
                        contacts={p.contacts}
                        embeddedName={p.contactName}
                        embeddedEmail={p.contactEmail}
                        disabled={isPending}
                        onAdd={(input) => addPartnerContactAction(slug, p.id, input)}
                        onUpdate={(id, input) =>
                          updatePartnerContactAction(slug, p.id, id, input)
                        }
                        onDelete={(id) => deletePartnerContactAction(slug, p.id, id)}
                      />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
