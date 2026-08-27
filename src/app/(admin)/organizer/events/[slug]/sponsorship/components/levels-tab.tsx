'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { useMemo, useState } from "react";
import { Dialog } from "radix-ui";
import type { SponsorBenefit } from "@prisma/client";
import { Plus, Trash2, Edit2 } from "lucide-react";
import type { BenefitInput, TierInput } from "../actions";
import { createTierAction, updateTierAction, deleteTierAction, createBenefitAction, updateBenefitAction, deleteBenefitAction } from "../actions";
import { EmptyState } from "@/components/organizer";
import { dollars, emptyTierForm, emptyBenefitForm, type TierFull, type AddOnFull, type RunFn } from "./_shared";

export function LevelsTab({
  eventId,
  slug,
  tiers,
  addOns,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  tiers: TierFull[];
  addOns: AddOnFull[];
  run: RunFn;
  isPending: boolean;
}) {
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<TierFull | null>(null);
  const [form, setForm] = useState(emptyTierForm);
  const [benefitDialogOpen, setBenefitDialogOpen] = useState(false);
  const [benefitTierId, setBenefitTierId] = useState<string | null>(null);
  const [editingBenefit, setEditingBenefit] = useState<SponsorBenefit | null>(null);
  const [benefitForm, setBenefitForm] = useState(emptyBenefitForm);

  const addOnNameById = useMemo(() => new Map(addOns.map((a) => [a.id, a.name])), [addOns]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyTierForm);
    setShowForm(true);
  };

  const openEdit = (tier: TierFull) => {
    setEditing(tier);
    setForm({
      name: tier.name,
      description: tier.description || '',
      kind: tier.kind,
      price: (tier.price / 100).toString(),
      maxSponsors: tier.maxSponsors?.toString() || '',
      boothIncluded: tier.boothIncluded,
      boothSizeOptions: tier.boothSizeOptions.join(', '),
      ticketsIncluded: tier.ticketsIncluded.toString(),
      emailMailings: tier.emailMailings.toString(),
    });
    setShowForm(true);
  };

  const openCreateBenefit = (tierId: string) => {
    setBenefitTierId(tierId);
    setEditingBenefit(null);
    const nextOrder = tiers.find((t) => t.id === tierId)?.benefitItems.length ?? 0;
    setBenefitForm({ ...emptyBenefitForm, displayOrder: String(nextOrder) });
    setBenefitDialogOpen(true);
  };

  const openEditBenefit = (tierId: string, b: SponsorBenefit) => {
    setBenefitTierId(tierId);
    setEditingBenefit(b);
    setBenefitForm({
      name: b.name,
      description: b.description,
      quantity: b.quantity?.toString() || '',
      displayOrder: String(b.displayOrder ?? 0),
      alsoGrantedByAddOnIds: [...(b.alsoGrantedByAddOnIds ?? [])],
    });
    setBenefitDialogOpen(true);
  };

  const closeBenefitDialog = () => {
    setBenefitDialogOpen(false);
    setBenefitTierId(null);
    setEditingBenefit(null);
    setBenefitForm(emptyBenefitForm);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input: TierInput = {
      name: form.name,
      description: form.description || null,
      kind: form.kind,
      price: Math.round(parseFloat(form.price || '0') * 100),
      maxSponsors: form.maxSponsors ? parseInt(form.maxSponsors, 10) : null,
      boothIncluded: form.boothIncluded,
      boothSizeOptions: form.boothSizeOptions
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      ticketsIncluded: parseInt(form.ticketsIncluded || '0', 10),
      emailMailings: parseInt(form.emailMailings || '0', 10),
      displayOrder: editing ? editing.displayOrder : tiers.length,
    };
    run(() => (editing ? updateTierAction(slug, editing.id, input) : createTierAction(slug, eventId, input)));
    setShowForm(false);
  };

  const submitBenefit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!benefitTierId) return;
    const input: BenefitInput = {
      name: benefitForm.name,
      description: benefitForm.description,
      quantity: benefitForm.quantity ? parseInt(benefitForm.quantity, 10) : null,
      displayOrder: parseInt(benefitForm.displayOrder || '0', 10) || 0,
      alsoGrantedByAddOnIds: benefitForm.alsoGrantedByAddOnIds,
    };
    run(() =>
      editingBenefit
        ? updateBenefitAction(slug, editingBenefit.id, input)
        : createBenefitAction(slug, benefitTierId, input)
    );
    closeBenefitDialog();
  };

  const toggleAddOnGrant = (addOnId: string) => {
    setBenefitForm((prev) => {
      const has = prev.alsoGrantedByAddOnIds.includes(addOnId);
      return {
        ...prev,
        alsoGrantedByAddOnIds: has
          ? prev.alsoGrantedByAddOnIds.filter((id) => id !== addOnId)
          : [...prev.alsoGrantedByAddOnIds, addOnId],
      };
    });
  };

  const inputClass =
    'w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          onClick={openCreate}
          className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-4 w-4" /> Add level
        </button>
      </div>

      {showForm && (
        <form onSubmit={submit} className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4">
          <h3 className="font-semibold text-white">{editing ? `Edit ${editing.name}` : 'New sponsorship level'}</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Name *</label>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputClass} placeholder="Gold" />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Price (USD)</label>
              <input type="number" min="0" step="1000" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className={inputClass} placeholder="50000" />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Inventory (max sponsors)</label>
              <input type="number" min="1" value={form.maxSponsors} onChange={(e) => setForm({ ...form, maxSponsors: e.target.value })} className={inputClass} placeholder="3" />
            </div>
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Description</label>
            <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputClass} rows={2} placeholder="What this level is for and who should buy it" />
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Type</label>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as 'LEVEL' | 'ORGANIZING' | 'MEDIA' })} className={inputClass}>
                <option value="LEVEL">Paid level</option>
                <option value="ORGANIZING">Organizing sponsor</option>
                <option value="MEDIA">Media partner</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Email mailings (80k+ list)</label>
              <input type="number" min="0" value={form.emailMailings} onChange={(e) => setForm({ ...form, emailMailings: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Tickets included</label>
              <input type="number" min="0" value={form.ticketsIncluded} onChange={(e) => setForm({ ...form, ticketsIncluded: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Booth sizes (comma-sep)</label>
              <input value={form.boothSizeOptions} onChange={(e) => setForm({ ...form, boothSizeOptions: e.target.value })} className={inputClass} placeholder="10x10, 10x12" />
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input type="checkbox" checked={form.boothIncluded} onChange={(e) => setForm({ ...form, boothIncluded: e.target.checked })} />
                Physical booth included
              </label>
            </div>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={isPending} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">
              {editing ? 'Save level' : 'Create level'}
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300 hover:bg-gray-600">
              Cancel
            </button>
          </div>
        </form>
      )}

      {tiers.length === 0 && !showForm && (
        <EmptyState
          title="No sponsorship levels yet"
          description="Add Presenting, Gold, Silver — or run the prospectus seed script."
          action={
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add level
            </button>
          }
        />
      )}

      {tiers.map((tier) => (
        <div key={tier.id} className="rounded-xl border border-gray-700 bg-gray-800/60 p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h3 className="text-lg font-semibold text-white">{tier.name}</h3>
                {tier.kind === 'ORGANIZING' ? (
                  <span className="rounded-full bg-purple-500/20 px-2 py-0.5 text-xs text-purple-300">Organizing</span>
                ) : (
                  <span className="text-blue-400 font-semibold">{dollars(tier.price)}</span>
                )}
                <span className="text-xs text-gray-400">
                  {tier._count.eventSponsors}
                  {tier.maxSponsors != null ? ` / ${tier.maxSponsors}` : ''} sold
                  {tier.maxSponsors != null && tier._count.eventSponsors >= tier.maxSponsors && (
                    <span className="ml-1 text-orange-400 font-medium">SOLD OUT</span>
                  )}
                </span>
              </div>
              {tier.description && <p className="mt-1 text-sm text-gray-400">{tier.description}</p>}
              <div className="mt-1 flex flex-wrap gap-3 text-xs text-gray-500">
                {tier.emailMailings > 0 && <span>{tier.emailMailings} email mailing{tier.emailMailings > 1 ? 's' : ''}</span>}
                {tier.ticketsIncluded > 0 && <span>{tier.ticketsIncluded} tickets</span>}
                {tier.boothIncluded && <span>Booth: {tier.boothSizeOptions.join(' / ') || 'any size'}</span>}
              </div>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openEdit(tier)}
                className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                title="Edit level"
                aria-label={`Edit level ${tier.name}`}
              >
                <Edit2 className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => run(() => deleteTierAction(slug, tier.id))}
                className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                title="Delete level"
                aria-label={`Delete level ${tier.name}`}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mt-4 border-t border-gray-700 pt-3">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-sm font-medium text-gray-300">Benefits</h4>
              <button
                type="button"
                onClick={() => openCreateBenefit(tier.id)}
                className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded"
              >
                <Plus className="h-3 w-3" /> Add benefit
              </button>
            </div>

            {tier.benefitItems.length === 0 && <p className="text-xs text-gray-500">No benefits listed yet.</p>}

            <ul className="space-y-1">
              {tier.benefitItems.map((b) => {
                const grantNames = (b.alsoGrantedByAddOnIds ?? [])
                  .map((id) => addOnNameById.get(id))
                  .filter(Boolean) as string[];
                return (
                  <li key={b.id} className="flex items-start justify-between gap-2 rounded-lg px-3 py-2 hover:bg-gray-700/40 group">
                    <div>
                      <span className="text-sm text-white">
                        {b.name}
                        {b.quantity ? <span className="text-gray-400"> × {b.quantity}</span> : null}
                      </span>
                      <p className="text-xs text-gray-400">{b.description}</p>
                      {grantNames.length > 0 && (
                        <p className="mt-0.5 text-[11px] text-amber-300/90">
                          Also granted by add-on: {grantNames.join(', ')}
                        </p>
                      )}
                    </div>
                    <div className="flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditBenefit(tier.id, b)}
                        className="rounded p-1 text-gray-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                        aria-label={`Edit benefit ${b.name}`}
                      >
                        <Edit2 className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => run(() => deleteBenefitAction(slug, b.id))}
                        className="rounded p-1 text-gray-400 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                        aria-label={`Delete benefit ${b.name}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ))}

      <BenefitDialog
        open={benefitDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeBenefitDialog();
          else setBenefitDialogOpen(true);
        }}
        editing={!!editingBenefit}
        form={benefitForm}
        setForm={setBenefitForm}
        addOns={addOns}
        onToggleAddOn={toggleAddOnGrant}
        onSubmit={submitBenefit}
        isPending={isPending}
        inputClass={inputClass}
      />
    </div>
  );
}

/** Accessible add/edit benefit dialog with add-on multi-select (#285). */

function BenefitDialog({
  open,
  onOpenChange,
  editing,
  form,
  setForm,
  addOns,
  onToggleAddOn,
  onSubmit,
  isPending,
  inputClass,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: boolean;
  form: typeof emptyBenefitForm;
  setForm: React.Dispatch<React.SetStateAction<typeof emptyBenefitForm>>;
  addOns: AddOnFull[];
  onToggleAddOn: (addOnId: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  isPending: boolean;
  inputClass: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-lg max-h-[min(90vh,720px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-gray-700 bg-gray-800 shadow-2xl focus:outline-none"
          aria-describedby="benefit-dialog-desc"
        >
          <form onSubmit={onSubmit} className="space-y-4 p-6">
            <div>
              <Dialog.Title className="text-lg font-semibold text-white">
                {editing ? 'Edit benefit' : 'Add benefit'}
              </Dialog.Title>
              <Dialog.Description id="benefit-dialog-desc" className="mt-1 text-sm text-gray-400">
                Shown on the public prospectus for this level and in the sponsor fulfillment checklist.
                Optionally grant the same benefit when a sponsor purchases selected add-ons.
              </Dialog.Description>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="benefit-name" className="block text-xs text-gray-400 mb-1">
                  Name *
                </label>
                <input
                  id="benefit-name"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className={inputClass}
                  placeholder="Email mailing"
                  autoFocus
                />
              </div>
              <div>
                <label htmlFor="benefit-description" className="block text-xs text-gray-400 mb-1">
                  Description *
                </label>
                <textarea
                  id="benefit-description"
                  required
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className={inputClass}
                  rows={3}
                  placeholder="Description shown on the prospectus and in the sponsor's checklist"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="benefit-quantity" className="block text-xs text-gray-400 mb-1">
                    Quantity (optional)
                  </label>
                  <input
                    id="benefit-quantity"
                    type="number"
                    min="1"
                    value={form.quantity}
                    onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                    className={inputClass}
                    placeholder="e.g. 3"
                  />
                </div>
                <div>
                  <label htmlFor="benefit-display-order" className="block text-xs text-gray-400 mb-1">
                    Display order
                  </label>
                  <input
                    id="benefit-display-order"
                    type="number"
                    value={form.displayOrder}
                    onChange={(e) => setForm({ ...form, displayOrder: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>

              <fieldset className="rounded-lg border border-gray-700 p-3">
                <legend className="px-1 text-xs font-medium text-gray-300">
                  Also granted by add-on purchase
                </legend>
                <p className="mb-2 text-[11px] text-gray-500">
                  Sponsors who purchase a selected add-on receive this benefit even if they are not on this level.
                </p>
                {addOns.length === 0 ? (
                  <p className="text-xs text-gray-500">No add-ons defined for this event yet.</p>
                ) : (
                  <ul className="max-h-40 space-y-1.5 overflow-y-auto" role="group" aria-label="Add-ons that also grant this benefit">
                    {addOns.map((a) => {
                      const checked = form.alsoGrantedByAddOnIds.includes(a.id);
                      return (
                        <li key={a.id}>
                          <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm text-gray-200 hover:bg-gray-700/50">
                            <input
                              type="checkbox"
                              className="mt-0.5 rounded border-gray-500 bg-gray-900 text-blue-500 focus-visible:ring-2 focus-visible:ring-blue-400"
                              checked={checked}
                              onChange={() => onToggleAddOn(a.id)}
                            />
                            <span>
                              <span className="font-medium text-white">{a.name}</span>
                              <span className="ml-1 text-xs text-gray-500">{dollars(a.price)}</span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </fieldset>
            </div>

            <div className="flex justify-end gap-2 border-t border-gray-700 pt-4">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                disabled={isPending}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                {editing ? 'Save benefit' : 'Add benefit'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ─── Add-ons ───────────────────────────────────────────────
