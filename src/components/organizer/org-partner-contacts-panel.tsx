'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, Star, Trash2, X } from 'lucide-react';
import {
  ORG_PARTNER_CONTACT_ROLES,
  type OrgPartnerContactRole,
  type OrgPartnerContactView,
} from '@/lib/org-partner-contacts-core';

type ActionResult = {
  success: boolean;
  error?: string;
  warning?: string | null;
};

type ContactInput = {
  name: string;
  email: string;
  role: string;
  isPrimary: boolean;
};

const ROLE_LABEL: Record<OrgPartnerContactRole, string> = {
  BILLING: 'Billing',
  SIGNATORY: 'Signatory',
  MARKETING: 'Marketing',
  ONSITE: 'On-site',
  OTHER: 'Other',
};

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

const EMPTY: ContactInput = {
  name: '',
  email: '',
  role: 'OTHER',
  isPrimary: false,
};

export default function OrgPartnerContactsPanel({
  contacts,
  embeddedName,
  embeddedEmail,
  disabled,
  onAdd,
  onUpdate,
  onDelete,
}: {
  contacts: OrgPartnerContactView[];
  embeddedName?: string | null;
  embeddedEmail?: string | null;
  disabled?: boolean;
  onAdd: (input: ContactInput) => Promise<ActionResult>;
  // `shownEmail` is the address this panel displayed when the edit form
  // opened or the delete was confirmed, so a caller can refuse a stale row.
  onUpdate: (id: string, input: ContactInput, shownEmail: string) => Promise<ActionResult>;
  onDelete: (id: string, shownEmail: string) => Promise<ActionResult>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingEmail, setEditingEmail] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<ContactInput>(EMPTY);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const busy = disabled || isPending;

  const openAdd = () => {
    setForm({ ...EMPTY, isPrimary: contacts.length === 0 });
    setEditingId(null);
    setAdding(true);
    setError(null);
  };

  const openEdit = (c: OrgPartnerContactView) => {
    setForm({
      name: c.name,
      email: c.email,
      role: c.role,
      isPrimary: c.isPrimary,
    });
    setEditingId(c.id);
    setEditingEmail(c.email);
    setAdding(false);
    setError(null);
  };

  const closeForm = () => {
    setAdding(false);
    setEditingId(null);
    setForm(EMPTY);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = editingId
        ? await onUpdate(editingId, form, editingEmail)
        : await onAdd(form);
      if (!result.success) {
        setError(result.error ?? 'Save failed');
        return;
      }
      setWarning(result.warning ?? null);
      closeForm();
      router.refresh();
    });
  };

  const remove = (c: OrgPartnerContactView) => {
    const lastPrimary = c.isPrimary && contacts.length === 1;
    if (lastPrimary) {
      setError(
        'Cannot delete the only contact. Add another contact first, then delete this primary.'
      );
      return;
    }
    const label = c.isPrimary
      ? `Delete primary contact “${c.name}”? Another contact will become primary.`
      : `Delete contact “${c.name}”?`;
    if (!window.confirm(label)) return;
    setError(null);
    startTransition(async () => {
      const result = await onDelete(c.id, c.email);
      if (!result.success) {
        setError(result.error ?? 'Delete failed');
        return;
      }
      setWarning(null);
      router.refresh();
    });
  };

  return (
    <section className="space-y-3" aria-labelledby="org-partner-contacts-heading">
      <div className="flex items-center justify-between gap-3">
        <h4 id="org-partner-contacts-heading" className="text-sm font-medium text-gray-300">
          Contacts
        </h4>
        <button
          type="button"
          onClick={openAdd}
          disabled={busy}
          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Add contact
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-800 bg-red-950/50 px-3 py-2 text-xs text-red-200"
        >
          {error}
        </div>
      )}
      {warning && (
        <div
          role="status"
          className="rounded-md border border-amber-800 bg-amber-950/40 px-3 py-2 text-xs text-amber-100"
        >
          {warning}
        </div>
      )}

      {contacts.length === 0 && !adding ? (
        <div className="rounded-md border border-dashed border-gray-700 bg-gray-950/40 px-3 py-4 text-xs text-gray-400">
          No contacts yet.
          {embeddedName || embeddedEmail ? (
            <>
              {' '}
              Embedded contact still in use:{' '}
              <span className="text-gray-300">
                {[embeddedName, embeddedEmail].filter(Boolean).join(' · ')}
              </span>
              . Add a contact (or run the backfill) to make it the primary row.
            </>
          ) : (
            <> Add the first contact — it becomes primary automatically.</>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-gray-800 rounded-md border border-gray-700">
          {contacts.map((c) => (
            <li
              key={c.id}
              className="flex items-start justify-between gap-3 px-3 py-2"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2 text-sm text-white">
                  <span className="font-medium">{c.name}</span>
                  {c.isPrimary && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200">
                      <Star className="h-3 w-3" aria-hidden />
                      Primary
                    </span>
                  )}
                  <span className="rounded-full bg-gray-800 px-2 py-0.5 text-[11px] text-gray-300">
                    {ROLE_LABEL[c.role] ?? c.role}
                  </span>
                </div>
                <div className="text-xs text-gray-400">{c.email}</div>
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  onClick={() => openEdit(c)}
                  disabled={busy}
                  className="rounded p-1.5 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-50"
                  aria-label={`Edit ${c.name}`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => remove(c)}
                  disabled={busy}
                  className="rounded p-1.5 text-gray-400 hover:bg-gray-800 hover:text-red-300 disabled:opacity-50"
                  aria-label={`Delete ${c.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {(adding || editingId) && (
        <form
          onSubmit={submit}
          className="space-y-3 rounded-md border border-gray-700 bg-gray-950/60 p-3"
        >
          <div className="flex items-center justify-between">
            <h5 className="text-sm font-medium text-white">
              {editingId ? 'Edit contact' : 'New contact'}
            </h5>
            <button
              type="button"
              onClick={closeForm}
              className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
              aria-label="Close contact form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-gray-300">
              Name <span className="text-red-400">*</span>
              <input
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-300">
              Email <span className="text-red-400">*</span>
              <input
                required
                type="email"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                className={fieldClass}
              />
            </label>
            <label className="block text-xs text-gray-300">
              Role
              <select
                value={form.role}
                onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}
                className={fieldClass}
              >
                {ORG_PARTNER_CONTACT_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABEL[role]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 pt-6 text-xs text-gray-300">
              <input
                type="checkbox"
                checked={form.isPrimary}
                onChange={(e) =>
                  setForm((f) => ({ ...f, isPrimary: e.target.checked }))
                }
                disabled={contacts.length === 0}
              />
              Primary contact
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {isPending ? 'Saving…' : 'Save contact'}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="rounded-md border border-gray-600 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
