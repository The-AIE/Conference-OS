'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { useState } from "react";
import type { SponsorAddOn, Sponsor } from "@prisma/client";
import { Plus, Trash2, Edit2 } from "lucide-react";
import { parseAddOnFormInput } from "@/lib/sponsorship-addon-form";
import type { AddOnInput } from "../actions";
import { createAddOnAction, updateAddOnAction, deleteAddOnAction } from "../actions";
import { EmptyState } from "@/components/organizer";
import { dollars, emptyAddOnForm, type AddOnFull, type RunFn } from "./_shared";

export function AddOnsTab({
  eventId,
  slug,
  addOns,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  addOns: AddOnFull[];
  run: RunFn;
  isPending: boolean;
}) {
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<SponsorAddOn | null>(null);
  const [form, setForm] = useState(emptyAddOnForm);
  const [formError, setFormError] = useState<string | null>(null);

  const inputClass =
    'w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

  const openCreate = () => {
    setEditing(null);
    setForm(emptyAddOnForm);
    setFormError(null);
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditing(null);
    setForm(emptyAddOnForm);
    setFormError(null);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = parseAddOnFormInput({
      name: form.name,
      description: form.description,
      priceDollars: form.price,
      inventory: form.inventory,
    });
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    const input: AddOnInput = parsed.value;
    // Keep the form open until the server action succeeds so validation/server
    // errors stay visible next to the fields (#734).
    run(
      () =>
        editing
          ? updateAddOnAction(slug, editing.id, input)
          : createAddOnAction(slug, eventId, input),
      { onSuccess: closeForm }
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center gap-3">
        <p className="text-sm text-gray-400">
          One-off sponsorships layered on top of a level — receptions, badges, t-shirts, lunches. Inventory-limited.
          Price is in USD (stored as cents).
        </p>
        <button
          type="button"
          onClick={openCreate}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <Plus className="h-4 w-4" aria-hidden="true" /> Add add-on
        </button>
      </div>

      {showForm && (
        <form onSubmit={submit} className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3">
          <h3 className="font-semibold text-white">{editing ? `Edit ${editing.name}` : 'New add-on'}</h3>
          {formError ? (
            <p className="text-sm text-red-300" role="alert">
              {formError}
            </p>
          ) : null}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor="addon-name" className="block text-xs text-gray-400 mb-1">
                Name *
              </label>
              <input
                id="addon-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className={inputClass}
                placeholder="Day 1 Reception Sponsor"
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="addon-price" className="block text-xs text-gray-400 mb-1">
                Price (USD)
              </label>
              <input
                id="addon-price"
                type="number"
                min="0"
                step="0.01"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
                className={inputClass}
                placeholder="e.g. 7500"
              />
            </div>
            <div>
              <label htmlFor="addon-inventory" className="block text-xs text-gray-400 mb-1">
                Inventory
              </label>
              <input
                id="addon-inventory"
                type="number"
                min="1"
                step="1"
                value={form.inventory}
                onChange={(e) => setForm({ ...form, inventory: e.target.value })}
                className={inputClass}
                placeholder="Usually 1"
              />
            </div>
          </div>
          <div>
            <label htmlFor="addon-description" className="block text-xs text-gray-400 mb-1">
              Description
            </label>
            <textarea
              id="addon-description"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className={inputClass}
              rows={2}
              placeholder="What the sponsor gets"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isPending}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              {editing ? 'Save' : 'Create'}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300 hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {addOns.map((a) => {
          const taken = a.purchases.length;
          const soldOut = taken >= a.inventory;
          return (
            <div key={a.id} className="rounded-xl border border-gray-700 bg-gray-800/60 p-4">
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-white">{a.name}</h3>
                    <span className="text-blue-400 text-sm font-medium">{dollars(a.price)}</span>
                  </div>
                  {a.description && <p className="text-xs text-gray-400 mt-1">{a.description}</p>}
                  <p className="mt-2 text-xs text-gray-500">
                    {taken} / {a.inventory} claimed{' '}
                    {soldOut && <span className="text-orange-400 font-medium">SOLD OUT</span>}
                  </p>
                  {a.purchases.length > 0 && (
                    <p className="text-xs text-gray-400 mt-1">
                      {a.purchases
                        .map((p) => p.eventSponsor?.sponsor?.companyName)
                        .filter(Boolean)
                        .join(', ')}
                    </p>
                  )}
                </div>
                <div className="flex gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(a);
                      setForm({
                        name: a.name,
                        description: a.description || '',
                        // Show dollars (cents / 100); preserve cents precision for non-round prices.
                        price: (a.price / 100).toString(),
                        inventory: a.inventory.toString(),
                      });
                      setFormError(null);
                      setShowForm(true);
                    }}
                    className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    aria-label={`Edit add-on ${a.name}`}
                  >
                    <Edit2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => run(() => deleteAddOnAction(slug, a.id))}
                    className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    aria-label={`Delete add-on ${a.name}`}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {addOns.length === 0 && !showForm && (
        <EmptyState
          title="No add-ons yet"
          description="Typical set: Day 1 & Day 2 reception, badge, t-shirt, Tuesday lunch."
          action={
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add add-on
            </button>
          }
        />
      )}
    </div>
  );
}

// ─── Booths ────────────────────────────────────────────────
