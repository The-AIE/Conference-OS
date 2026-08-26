'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from 'radix-ui';
import type {
  SponsorTier,
  SponsorBenefit,
  SponsorAddOn,
  EventSponsorAddOn,
  BoothSpace,
  EventSponsor,
  OrgPartnerContact,
  Sponsor,
  SponsorBenefitStatus,
  VirtualBooth,
  VirtualBoothOffer,
  VirtualBoothAsset,
} from '@prisma/client';
import { Plus, Trash2, Edit2, Check, X, Award, Gift, Store, Building2, CheckSquare, Square, Ban, Unlock, BarChart3, Map as MapIcon, Mail } from 'lucide-react';
import type { InventoryItem, InventoryKpis } from '@/lib/services/sponsorship';
import { computeEffectiveBenefits } from '@/lib/sponsorship-effective-benefits';
import { parseAddOnFormInput } from '@/lib/sponsorship-addon-form';
import type { AddOnInput, BenefitInput, TierInput } from './actions';
import {
  createTierAction,
  updateTierAction,
  deleteTierAction,
  createBenefitAction,
  updateBenefitAction,
  deleteBenefitAction,
  createAddOnAction,
  updateAddOnAction,
  deleteAddOnAction,
  assignAddOnAction,
  removeAddOnAssignmentAction,
  createBoothsAction,
  deleteBoothAction,
  releaseBoothAction,
  blockBoothAction,
  getVenueLayoutsForEventAction,
  instantiateVenueBoothsAction,
  addSponsorAction,
  addSponsorContactAction,
  updateSponsorContactAction,
  deleteSponsorContactAction,
  setEventSponsorLogoAction,
  setSponsorPaidAction,
  removeSponsorAction,
  setBenefitStatusAction,
  setInventoryCommitmentAction,
  setProspectusAvailabilityAction,
  setCompAllotmentOverrideAction,
  allocateCompTicketsAction
} from './actions';
import { invitePartnerToOnboardingAction } from './invite-actions';
import { EmptyState, ErrorBanner } from '@/components/organizer';
import { HostedImageField } from '@/components/hosted-image-field';
import OrgPartnerContactsPanel from '@/components/organizer/org-partner-contacts-panel';
import { resolvePrimaryContact } from '@/lib/org-partner-contacts-core';
import { seededBadgeLabel } from '@/lib/seed-provenance';

type TierFull = SponsorTier & {
  benefitItems: SponsorBenefit[];
  _count: { eventSponsors: number };
};

type AddOnFull = SponsorAddOn & {
  purchases: (EventSponsorAddOn & { eventSponsor: EventSponsor & { sponsor: Sponsor } })[];
};

type BoothFull = BoothSpace & {
  eventSponsor: (EventSponsor & { sponsor: Sponsor }) | null;
};

type EventSponsorFull = EventSponsor & {
  sponsor: Sponsor & { contacts: OrgPartnerContact[] };
  tier: SponsorTier & { benefitItems: SponsorBenefit[] };
  benefitStatuses: SponsorBenefitStatus[];
  addOns: (EventSponsorAddOn & { addOn: SponsorAddOn })[];
  booths: BoothSpace[];
  virtualBooth: (VirtualBooth & { offers: VirtualBoothOffer[]; assets: VirtualBoothAsset[] }) | null;
};

type CompUsageView = {
  allotment: number;
  claimed: number;
  open: number;
  remaining: number;
  used: number;
  summaryLabel: string;
  tierTicketsIncluded: number;
  overrideAllotment: number | null;
};

type TicketTypeOption = {
  id: string;
  name: string;
  isComped: boolean;
  price: number;
};

interface Props {
  eventId: string;
  slug: string;
  tiers: TierFull[];
  addOns: AddOnFull[];
  booths: BoothFull[];
  eventSponsors: EventSponsorFull[];
  inventoryItems: InventoryItem[];
  inventoryKpis: InventoryKpis;
  showProspectusAvailability: boolean;
  compUsageBySponsor: Record<string, CompUsageView>;
  ticketTypes: TicketTypeOption[];
}

const dollars = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

const emptyTierForm = {
  name: '',
  description: '',
  kind: 'LEVEL' as 'LEVEL' | 'ORGANIZING' | 'MEDIA',
  price: '',
  maxSponsors: '',
  boothIncluded: false,
  boothSizeOptions: '',
  ticketsIncluded: '0',
  emailMailings: '0',
};

const emptyBenefitForm = {
  name: '',
  description: '',
  quantity: '',
  displayOrder: '0',
  alsoGrantedByAddOnIds: [] as string[],
};
const emptyAddOnForm = { name: '', description: '', price: '', inventory: '1' };
const emptyBoothForm = { sizeLabel: '10x10', prefix: '', startNumber: '101', count: '10', price: '' };
const emptySponsorForm = {
  companyName: '',
  contactName: '',
  contactEmail: '',
  website: '',
  logoUrl: '',
  tierId: '',
};

export default function SponsorshipManager({
  eventId,
  slug,
  tiers,
  addOns,
  booths,
  eventSponsors,
  inventoryItems,
  inventoryKpis,
  showProspectusAvailability,
  compUsageBySponsor,
  ticketTypes,
}: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<'levels' | 'addons' | 'booths' | 'sponsors' | 'tracker'>('levels');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const run = (
    fn: () => Promise<{ success: boolean; error?: string }>,
    opts?: { onSuccess?: () => void }
  ) => {
    setError(null);
    startTransition(async () => {
      try {
        const result = await fn();
        if (!result.success) {
          setError(result.error || 'Something went wrong');
        } else {
          opts?.onSuccess?.();
          router.refresh();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Something went wrong');
      }
    });
  };

  const tabs = [
    { key: 'levels' as const, label: 'Levels & Benefits', icon: Award },
    { key: 'addons' as const, label: 'Add-Ons', icon: Gift },
    { key: 'booths' as const, label: 'Booths', icon: Store },
    { key: 'sponsors' as const, label: 'Sponsors', icon: Building2 },
    { key: 'tracker' as const, label: 'Inventory & Revenue', icon: BarChart3 },
  ];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-bold tracking-tight text-white">Sponsorship</h1>
        <p className="mt-2 text-sm text-gray-400">
          Build the prospectus: levels, benefits, add-on sponsorships, and booth inventory.{' '}
          <a
            href={`/events/${slug}/sponsors/prospectus`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded"
          >
            View public prospectus →
          </a>
          {' · '}
          <a
            href={`/organizer/events/${slug}/lead-capture`}
            className="text-blue-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded"
          >
            Booth lead-capture tokens →
          </a>
        </p>
      </header>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Sponsorship sections">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                tab === t.key ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </div>

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} className="mb-0" />
      ) : null}

      {tab === 'levels' && (
        <LevelsTab eventId={eventId} slug={slug} tiers={tiers} addOns={addOns} run={run} isPending={isPending} />
      )}
      {tab === 'addons' && <AddOnsTab eventId={eventId} slug={slug} addOns={addOns} run={run} isPending={isPending} />}
      {tab === 'booths' && <BoothsTab eventId={eventId} slug={slug} booths={booths} run={run} isPending={isPending} />}
      {tab === 'sponsors' && (
        <SponsorsTab
          eventId={eventId}
          slug={slug}
          tiers={tiers}
          addOns={addOns}
          eventSponsors={eventSponsors}
          compUsageBySponsor={compUsageBySponsor}
          ticketTypes={ticketTypes}
          run={run}
          isPending={isPending}
        />
      )}
      {tab === 'tracker' && (
        <TrackerTab
          eventId={eventId}
          slug={slug}
          items={inventoryItems}
          kpis={inventoryKpis}
          showProspectusAvailability={showProspectusAvailability}
          run={run}
          isPending={isPending}
        />
      )}
    </div>
  );
}

// ─── Levels & benefits ─────────────────────────────────────

type RunFn = (
  fn: () => Promise<{ success: boolean; error?: string }>,
  opts?: { onSuccess?: () => void }
) => void;

function LevelsTab({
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

function AddOnsTab({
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

type VenueLayoutOption = {
  id: string;
  name: string;
  floorPlanUrl: string | null;
  booths: {
    id: string;
    boothNumber: string;
    sizeLabel: string;
  }[];
};

function BoothsTab({
  eventId,
  slug,
  booths,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  booths: BoothFull[];
  run: RunFn;
  isPending: boolean;
}) {
  const [form, setForm] = useState(emptyBoothForm);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importInfo, setImportInfo] = useState<string | null>(null);
  const [venueName, setVenueName] = useState<string | null>(null);
  const [layouts, setLayouts] = useState<VenueLayoutOption[]>([]);
  const [selectedLayoutId, setSelectedLayoutId] = useState('');
  const [selectedBoothIds, setSelectedBoothIds] = useState<Set<string>>(new Set());

  const inputClass =
    'w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run(() =>
      createBoothsAction(slug, eventId, {
        sizeLabel: form.sizeLabel,
        prefix: form.prefix,
        startNumber: parseInt(form.startNumber, 10),
        count: parseInt(form.count, 10),
        price: form.price ? Math.round(parseFloat(form.price) * 100) : null,
      })
    );
    setShowForm(false);
  };

  const openImport = async () => {
    setShowImport(true);
    setImportError(null);
    setImportInfo(null);
    setImportLoading(true);
    try {
      const result = await getVenueLayoutsForEventAction(eventId);
      if (!result.success) {
        setImportError(result.error || 'Failed to load venue layouts');
        setLayouts([]);
        return;
      }
      setVenueName(result.venueName ?? null);
      const next = (result.layouts ?? []).map((l) => ({
        id: l.id,
        name: l.name,
        floorPlanUrl: l.floorPlanUrl,
        booths: l.booths.map((b) => ({
          id: b.id,
          boothNumber: b.boothNumber,
          sizeLabel: b.sizeLabel,
        })),
      }));
      setLayouts(next);
      const first = next[0];
      if (first) {
        setSelectedLayoutId(first.id);
        setSelectedBoothIds(new Set(first.booths.map((b) => b.id)));
      } else {
        setSelectedLayoutId('');
        setSelectedBoothIds(new Set());
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to load venue layouts');
    } finally {
      setImportLoading(false);
    }
  };

  const selectedLayout = layouts.find((l) => l.id === selectedLayoutId) ?? null;
  const existingNumbers = useMemo(
    () => new Set(booths.map((b) => b.boothNumber)),
    [booths]
  );

  const selectLayout = (layoutId: string) => {
    setSelectedLayoutId(layoutId);
    const layout = layouts.find((l) => l.id === layoutId);
    setSelectedBoothIds(new Set(layout?.booths.map((b) => b.id) ?? []));
  };

  const toggleBooth = (id: string) => {
    setSelectedBoothIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitImport = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLayoutId || selectedBoothIds.size === 0) {
      setImportError('Select a layout and at least one booth.');
      return;
    }
    setImportError(null);
    setImportInfo(null);
    run(async () => {
      const result = await instantiateVenueBoothsAction(
        slug,
        eventId,
        selectedLayoutId,
        [...selectedBoothIds]
      );
      if (result.success) {
        const skipped = result.skippedAlreadyInstantiated?.length ?? 0;
        setImportInfo(
          `Imported ${result.createdCount ?? 0} booth${
            (result.createdCount ?? 0) === 1 ? '' : 's'
          }${skipped ? ` (${skipped} already on this event skipped)` : ''}.`
        );
        if ((result.createdCount ?? 0) > 0) {
          setShowImport(false);
        }
      }
      return result;
    });
  };

  const now = new Date();
  const statusFor = (b: BoothFull) => {
    if (b.status === 'HELD' && b.heldUntil && new Date(b.heldUntil) < now) return 'AVAILABLE';
    return b.status;
  };

  const sizes = [...new Set(booths.map((b) => b.sizeLabel))];

  const statusStyles: Record<string, string> = {
    AVAILABLE: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    HELD: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300',
    ASSIGNED: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
    BLOCKED: 'border-gray-600 bg-gray-800 text-gray-500',
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start">
        <p className="text-sm text-gray-400">
          Booth inventory sets the limit on physical booths. Sponsors pick from what&apos;s available in their portal (30-minute hold, then confirm). Import a venue layout to reuse floor-plan geometry without redrawing.
        </p>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void openImport()}
            className="flex items-center gap-2 rounded-lg border border-gray-600 bg-gray-800 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <MapIcon className="h-4 w-4" aria-hidden />
            Import from venue
          </button>
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <Plus className="h-4 w-4" /> Add booths
          </button>
        </div>
      </div>

      {importInfo && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200"
        >
          {importInfo}
        </div>
      )}

      {showImport && (
        <form
          onSubmit={submitImport}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4"
          aria-labelledby="import-venue-layout-heading"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 id="import-venue-layout-heading" className="font-semibold text-white">
                Import from venue layout
              </h3>
              <p className="text-xs text-gray-400 mt-1">
                {venueName
                  ? `Venue: ${venueName}. Select which template booths become sellable on this event.`
                  : 'This event has no venue assigned — assign a venue first, then define booth layouts under Organizer → Venues.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="rounded p-1 text-gray-400 hover:text-white"
              aria-label="Close import panel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {importLoading ? (
            <p className="text-sm text-gray-400">Loading layouts…</p>
          ) : layouts.length === 0 ? (
            <p className="text-sm text-gray-400">
              No venue booth layouts found. Create them under{' '}
              <a href="/organizer/venues" className="text-blue-400 hover:underline">
                Venues → Booth Layout
              </a>
              .
            </p>
          ) : (
            <>
              <div>
                <label htmlFor="import-layout" className="block text-xs text-gray-400 mb-1">
                  Layout / level
                </label>
                <select
                  id="import-layout"
                  value={selectedLayoutId}
                  onChange={(e) => selectLayout(e.target.value)}
                  className={inputClass}
                >
                  {layouts.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.booths.length} booths)
                    </option>
                  ))}
                </select>
              </div>

              {selectedLayout && (
                <fieldset>
                  <legend className="text-xs text-gray-400 mb-2">
                    Booths to make sellable
                  </legend>
                  <div className="mb-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="text-xs text-blue-400 hover:underline"
                      onClick={() =>
                        setSelectedBoothIds(
                          new Set(selectedLayout.booths.map((b) => b.id))
                        )
                      }
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="text-xs text-blue-400 hover:underline"
                      onClick={() => setSelectedBoothIds(new Set())}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      className="text-xs text-blue-400 hover:underline"
                      onClick={() =>
                        setSelectedBoothIds(
                          new Set(
                            selectedLayout.booths
                              .filter((b) => !existingNumbers.has(b.boothNumber))
                              .map((b) => b.id)
                          )
                        )
                      }
                    >
                      Select not yet imported
                    </button>
                  </div>
                  <ul className="max-h-56 overflow-y-auto rounded-lg border border-gray-700 divide-y divide-gray-800">
                    {selectedLayout.booths.map((b) => {
                      const already = existingNumbers.has(b.boothNumber);
                      const checked = selectedBoothIds.has(b.id);
                      return (
                        <li key={b.id}>
                          <label className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-800/80">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBooth(b.id)}
                              className="rounded border-gray-600 bg-gray-900 text-blue-500 focus:ring-blue-500"
                            />
                            <span className="font-medium text-white">{b.boothNumber}</span>
                            <span className="text-gray-400">{b.sizeLabel}</span>
                            {already && (
                              <span className="ml-auto text-[10px] uppercase tracking-wide text-amber-300/90">
                                already on event
                              </span>
                            )}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </fieldset>
              )}

              {importError && (
                <p role="alert" className="text-sm text-red-300">
                  {importError}
                </p>
              )}

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isPending || selectedBoothIds.size === 0}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  Import selected
                </button>
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300"
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {showForm && (
        <form onSubmit={submit} className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Size</label>
              <select value={form.sizeLabel} onChange={(e) => setForm({ ...form, sizeLabel: e.target.value })} className={inputClass}>
                <option value="10x10">10×10</option>
                <option value="10x12">10×12</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Number prefix</label>
              <input value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} className={inputClass} placeholder="(optional)" />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Start #</label>
              <input type="number" min="1" required value={form.startNumber} onChange={(e) => setForm({ ...form, startNumber: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">How many</label>
              <input type="number" min="1" required value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Upcharge (USD, optional)</label>
              <input type="number" min="0" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className={inputClass} />
            </div>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={isPending} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 disabled:opacity-50">
              Create booths
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300">
              Cancel
            </button>
          </div>
        </form>
      )}

      {sizes.map((size) => {
        const group = booths.filter((b) => b.sizeLabel === size);
        const available = group.filter((b) => statusFor(b) === 'AVAILABLE').length;
        return (
          <div key={size} className="rounded-xl border border-gray-700 bg-gray-800/60 p-4">
            <h3 className="font-semibold text-white mb-3">
              {size} booths <span className="text-sm font-normal text-gray-400">— {available} of {group.length} available</span>
            </h3>
            <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-2">
              {group.map((b) => {
                const st = statusFor(b);
                return (
                  <div key={b.id} className={`relative rounded-lg border px-2 py-2 text-center text-xs group ${statusStyles[st]}`} title={b.eventSponsor ? `${b.boothNumber}: ${b.eventSponsor.sponsor.companyName}` : `${b.boothNumber}: ${st.toLowerCase()}`}>
                    <div className="font-semibold">{b.boothNumber}</div>
                    <div className="truncate text-[10px] opacity-80">
                      {b.eventSponsor ? b.eventSponsor.sponsor.companyName : st === 'BLOCKED' ? 'blocked' : st.toLowerCase()}
                    </div>
                    <div className="absolute inset-0 hidden group-hover:flex items-center justify-center gap-1 rounded-lg bg-gray-900/90 group-focus-within:flex">
                      {st === 'ASSIGNED' || st === 'HELD' ? (
                        <button
                          type="button"
                          onClick={() => run(() => releaseBoothAction(slug, b.id))}
                          title="Release"
                          aria-label={`Release booth ${b.boothNumber}`}
                          className="rounded p-1 text-yellow-300 hover:text-yellow-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300"
                        >
                          <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => run(() => blockBoothAction(slug, b.id, st !== 'BLOCKED'))}
                            title={st === 'BLOCKED' ? 'Unblock' : 'Block'}
                            aria-label={
                              st === 'BLOCKED'
                                ? `Unblock booth ${b.boothNumber}`
                                : `Block booth ${b.boothNumber}`
                            }
                            className="rounded p-1 text-gray-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                          >
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => run(() => deleteBoothAction(slug, b.id))}
                            title="Delete"
                            aria-label={`Delete booth ${b.boothNumber}`}
                            className="rounded p-1 text-gray-300 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {booths.length === 0 && !showForm && (
        <EmptyState
          title="No booth inventory yet"
          description="Add a block of 10×10s and 10×12s to set floor limits."
          action={
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add booths
            </button>
          }
        />
      )}
    </div>
  );
}

// ─── Sponsors & checklists ─────────────────────────────────

function EventSponsorLogoEditor({
  eventId,
  slug,
  eventSponsorId,
  initialUrl,
  inputClass,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  eventSponsorId: string;
  initialUrl: string;
  inputClass: string;
  run: RunFn;
  isPending: boolean;
}) {
  const [logoUrl, setLogoUrl] = useState(initialUrl);
  useEffect(() => {
    setLogoUrl(initialUrl);
  }, [initialUrl]);
  const dirty = logoUrl !== initialUrl;

  return (
    <div className="space-y-2">
      <HostedImageField
        eventId={eventId}
        kind="logo"
        id={`sponsor-logo-${eventSponsorId}`}
        label="Logo"
        value={logoUrl}
        onChange={setLogoUrl}
        disabled={isPending}
        inputClassName={inputClass}
        placeholder="https://…"
      />
      <button
        type="button"
        disabled={isPending || !dirty}
        onClick={() =>
          run(() =>
            setEventSponsorLogoAction(slug, eventSponsorId, logoUrl.trim() || null)
          )
        }
        className="rounded-lg bg-gray-700 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-600 disabled:opacity-50"
      >
        Save logo
      </button>
    </div>
  );
}

function SponsorsTab({
  eventId,
  slug,
  tiers,
  addOns,
  eventSponsors,
  compUsageBySponsor,
  ticketTypes,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  tiers: TierFull[];
  addOns: AddOnFull[];
  eventSponsors: EventSponsorFull[];
  compUsageBySponsor: Record<string, CompUsageView>;
  ticketTypes: TicketTypeOption[];
  run: RunFn;
  isPending: boolean;
}) {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptySponsorForm);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [allotmentDrafts, setAllotmentDrafts] = useState<Record<string, string>>({});
  const [allocateDrafts, setAllocateDrafts] = useState<
    Record<string, { ticketTypeId: string; count: string; expiryDays: string }>
  >({});
  const [freshLinksBySponsor, setFreshLinksBySponsor] = useState<
    Record<string, Array<{ id: string; claimUrl: string }>>
  >({});

  // Event-wide benefit catalog for add-on-granted entitlement union (#285).
  const eventBenefits = useMemo(
    () =>
      tiers.flatMap((t) =>
        t.benefitItems.map((b) => ({
          id: b.id,
          tierId: b.tierId,
          name: b.name,
          description: b.description,
          quantity: b.quantity,
          displayOrder: b.displayOrder,
          alsoGrantedByAddOnIds: b.alsoGrantedByAddOnIds ?? [],
        }))
      ),
    [tiers]
  );

  const inputClass =
    'w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run(() =>
      addSponsorAction(slug, eventId, {
        companyName: form.companyName,
        contactName: form.contactName,
        contactEmail: form.contactEmail,
        website: form.website || null,
        logoUrl: form.logoUrl || null,
        tierId: form.tierId,
      })
    );
    setShowForm(false);
    setForm(emptySponsorForm);
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-gray-400">
          Sponsors see their benefits and checklist in the sponsor portal. The contact email is what links their login.
        </p>
        <button onClick={() => setShowForm(true)} className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 shrink-0">
          <Plus className="h-4 w-4" /> Add sponsor
        </button>
      </div>

      {showForm && (
        <form onSubmit={submit} className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input required value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} className={inputClass} placeholder="Company name *" />
            <select required value={form.tierId} onChange={(e) => setForm({ ...form, tierId: e.target.value })} className={inputClass}>
              <option value="">Select level *</option>
              {tiers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.maxSponsors != null && t._count.eventSponsors >= t.maxSponsors ? ' (sold out)' : ''}
                </option>
              ))}
            </select>
            <input required value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} className={inputClass} placeholder="Contact name *" />
            <input required type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} className={inputClass} placeholder="Contact email *" />
            <input value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} className={inputClass} placeholder="Website (https://…)" />
            <div className="md:col-span-2">
              <HostedImageField
                eventId={eventId}
                kind="logo"
                id="sponsor-logo-url"
                label="Logo"
                value={form.logoUrl}
                onChange={(logoUrl) => setForm({ ...form, logoUrl })}
                disabled={isPending}
                inputClassName={inputClass}
                placeholder="https://…"
              />
            </div>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={isPending} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 disabled:opacity-50">
              Add sponsor
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300">
              Cancel
            </button>
          </div>
        </form>
      )}

      {eventSponsors.map((es) => {
        const statusByBenefit = new Map(es.benefitStatuses.map((s) => [s.benefitId, s]));
        const tierBenefits = es.tier.benefitItems.map((b) => ({
          id: b.id,
          tierId: b.tierId,
          name: b.name,
          description: b.description,
          quantity: b.quantity,
          displayOrder: b.displayOrder,
          alsoGrantedByAddOnIds: b.alsoGrantedByAddOnIds ?? [],
        }));
        const effectiveBenefits = computeEffectiveBenefits(
          tierBenefits,
          eventBenefits,
          es.addOns.map((p) => p.addOnId)
        );
        const done = effectiveBenefits.filter((b) => statusByBenefit.get(b.id)?.completed).length;
        const total = effectiveBenefits.length;
        const availableAddOns = addOns.filter(
          (a) => a.isActive && !es.addOns.some((p) => p.addOnId === a.id) && a.purchases.length < a.inventory
        );
        return (
          <div key={es.id} className="rounded-xl border border-gray-700 bg-gray-800/60 p-4">
            <div className="flex items-start justify-between gap-4">
              <button className="text-left flex-1" onClick={() => setExpanded(expanded === es.id ? null : es.id)}>
                <div className="flex items-center gap-3 flex-wrap">
                  <h3 className="font-semibold text-white">{es.sponsor.companyName}</h3>
                  {seededBadgeLabel(es.sponsor.seedBatch) ? (
                    <span className="rounded-full bg-amber-900/60 px-2 py-0.5 text-xs text-amber-300">
                      Seeded
                    </span>
                  ) : null}
                  <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-xs text-blue-300">{es.tier.name}</span>
                  {es.paid ? (
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-xs text-emerald-300">Paid</span>
                  ) : (
                    <span className="rounded-full bg-orange-500/20 px-2 py-0.5 text-xs text-orange-300">Unpaid</span>
                  )}
                  {es.boothNumber && <span className="text-xs text-gray-400">Booth {es.boothNumber}</span>}
                  {total > 0 && (
                    <span className="text-xs text-gray-400">
                      Benefits used: {done}/{total}
                    </span>
                  )}
                  {es.addOns.length > 0 && (
                    <span className="text-xs text-gray-400">Add-ons: {es.addOns.map((p) => p.addOn.name).join(', ')}</span>
                  )}
                  {(() => {
                    const usage = compUsageBySponsor[es.id];
                    if (!usage) return null;
                    return (
                      <span className="text-xs text-violet-300">
                        Comps: {usage.claimed}/{usage.allotment} claimed · {usage.remaining} left
                      </span>
                    );
                  })()}
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  {(() => {
                    const primary = resolvePrimaryContact(es.sponsor.contacts, {
                      name: es.sponsor.contactName,
                      email: es.sponsor.contactEmail,
                    });
                    return `${primary.name} · ${primary.email}`;
                  })()}
                </p>
              </button>
              <div className="flex gap-1 shrink-0">
                <button
                  onClick={() => run(() => invitePartnerToOnboardingAction(slug, es.id))}
                  className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-blue-300"
                  title="Email onboarding invite"
                >
                  <Mail className="h-4 w-4" />
                </button>
                <button
                  onClick={() => run(() => setSponsorPaidAction(slug, es.id, !es.paid))}
                  className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-emerald-400"
                  title={es.paid ? 'Mark unpaid' : 'Mark paid'}
                >
                  <Check className="h-4 w-4" />
                </button>
                <button onClick={() => run(() => removeSponsorAction(slug, es.id))} className="rounded p-2 text-gray-400 hover:bg-gray-700 hover:text-red-400" title="Remove sponsor">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {expanded === es.id && (
              <div className="mt-4 border-t border-gray-700 pt-4 grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="lg:col-span-2">
                  <OrgPartnerContactsPanel
                    contacts={es.sponsor.contacts}
                    embeddedName={es.sponsor.contactName}
                    embeddedEmail={es.sponsor.contactEmail}
                    disabled={isPending}
                    onAdd={(input) => addSponsorContactAction(slug, es.sponsor.id, input)}
                    onUpdate={(id, input) =>
                      updateSponsorContactAction(slug, es.sponsor.id, id, input)
                    }
                    onDelete={(id) => deleteSponsorContactAction(slug, es.sponsor.id, id)}
                  />
                </div>
                <div>
                  <h4 className="text-sm font-medium text-gray-300 mb-2">Benefit checklist</h4>
                  {effectiveBenefits.length === 0 && (
                    <p className="text-xs text-gray-500">No benefits from this level or purchased add-ons.</p>
                  )}
                  <ul className="space-y-1">
                    {effectiveBenefits.map((b) => {
                      const st = statusByBenefit.get(b.id);
                      const completed = !!st?.completed;
                      const fromAddOnOnly = !es.tier.benefitItems.some((tb) => tb.id === b.id);
                      return (
                        <li key={b.id}>
                          <button
                            disabled={isPending}
                            onClick={() => run(() => setBenefitStatusAction(slug, es.id, b.id, !completed))}
                            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-gray-700/40"
                          >
                            {completed ? (
                              <CheckSquare className="h-4 w-4 mt-0.5 text-emerald-400 shrink-0" />
                            ) : (
                              <Square className="h-4 w-4 mt-0.5 text-gray-500 shrink-0" />
                            )}
                            <span>
                              <span className={`text-sm ${completed ? 'text-gray-400 line-through' : 'text-white'}`}>
                                {b.name}
                                {b.quantity ? ` × ${b.quantity}` : ''}
                              </span>
                              <span className="block text-xs text-gray-500">{b.description}</span>
                              {fromAddOnOnly && (
                                <span className="block text-[11px] text-amber-300/90">Via add-on purchase</span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <div className="space-y-4">
                  <EventSponsorLogoEditor
                    eventId={eventId}
                    slug={slug}
                    eventSponsorId={es.id}
                    initialUrl={es.logoUrl || es.sponsor.logoUrl || ''}
                    inputClass={inputClass}
                    run={run}
                    isPending={isPending}
                  />
                  <div>
                    <h4 className="text-sm font-medium text-gray-300 mb-2">Add-ons</h4>
                    {es.addOns.length > 0 && (
                      <ul className="space-y-1 mb-2">
                        {es.addOns.map((p) => (
                          <li key={p.id} className="flex items-center justify-between rounded-lg bg-gray-900/50 px-3 py-1.5">
                            <span className="text-sm text-white">
                              {p.addOn.name} <span className="text-gray-500 text-xs">{dollars(p.addOn.price)}</span>
                            </span>
                            <button onClick={() => run(() => removeAddOnAssignmentAction(slug, es.id, p.addOnId))} className="text-gray-500 hover:text-red-400">
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {availableAddOns.length > 0 ? (
                      <select
                        className={inputClass}
                        value=""
                        onChange={(e) => {
                          if (e.target.value) run(() => assignAddOnAction(slug, es.id, e.target.value));
                        }}
                      >
                        <option value="">+ Assign an add-on…</option>
                        {availableAddOns.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} — {dollars(a.price)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      es.addOns.length === 0 && <p className="text-xs text-gray-500">No add-ons available.</p>
                    )}
                  </div>
                  <div>
                    <h4 className="text-sm font-medium text-gray-300 mb-1">Virtual booth</h4>
                    <p className="text-xs text-gray-500">
                      {es.virtualBooth
                        ? `${es.virtualBooth.assets.length} asset(s), ${es.virtualBooth.offers.length}/3 offers${es.virtualBooth.isPublished ? '' : ' — unpublished'}`
                        : 'Not set up yet — the sponsor builds this in their portal.'}
                    </p>
                  </div>
                  {/* Comp tickets (#139) */}
                  {(() => {
                    const usage = compUsageBySponsor[es.id] ?? {
                      allotment: es.tier.ticketsIncluded,
                      claimed: 0,
                      open: 0,
                      remaining: es.tier.ticketsIncluded,
                      used: 0,
                      summaryLabel: 'No comp allotment',
                      tierTicketsIncluded: es.tier.ticketsIncluded,
                      overrideAllotment: null as number | null,
                    };
                    const draft =
                      allocateDrafts[es.id] ?? {
                        ticketTypeId:
                          ticketTypes.find((t) => t.isComped)?.id || ticketTypes[0]?.id || '',
                        count: '1',
                        expiryDays: '30',
                      };
                    const allotmentDraft =
                      allotmentDrafts[es.id] ??
                      String(
                        usage.overrideAllotment != null
                          ? usage.overrideAllotment
                          : usage.tierTicketsIncluded
                      );
                    const fresh = freshLinksBySponsor[es.id] || [];
                    return (
                      <div className="rounded-lg border border-violet-500/30 bg-violet-500/5 p-3 space-y-3">
                        <div>
                          <h4 className="text-sm font-medium text-violet-200 mb-1">
                            Comp passes
                          </h4>
                          <p className="text-xs text-gray-400">{usage.summaryLabel}</p>
                          <p className="text-[11px] text-gray-500 mt-0.5">
                            Tier default {usage.tierTicketsIncluded}
                            {usage.overrideAllotment != null
                              ? ` · override ${usage.overrideAllotment}`
                              : ''}
                            {' · '}
                            {usage.claimed} claimed · {usage.open} open · {usage.remaining} remaining
                          </p>
                        </div>
                        <div className="flex flex-wrap items-end gap-2">
                          <div>
                            <label className="block text-[11px] text-gray-400 mb-0.5">
                              Allotment override
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={allotmentDraft}
                              onChange={(e) =>
                                setAllotmentDrafts((prev) => ({
                                  ...prev,
                                  [es.id]: e.target.value,
                                }))
                              }
                              className={inputClass + ' w-24'}
                            />
                          </div>
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => {
                              const n = parseInt(allotmentDraft, 10);
                              if (!Number.isFinite(n) || n < 0) return;
                              run(() => setCompAllotmentOverrideAction(slug, es.id, n));
                            }}
                            className="rounded-lg bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                          >
                            Save override
                          </button>
                          {usage.overrideAllotment != null && (
                            <button
                              type="button"
                              disabled={isPending}
                              onClick={() =>
                                run(() => setCompAllotmentOverrideAction(slug, es.id, null))
                              }
                              className="rounded-lg bg-gray-700 px-3 py-2 text-xs text-gray-300 hover:bg-gray-600 disabled:opacity-50"
                            >
                              Clear override
                            </button>
                          )}
                        </div>
                        {usage.remaining > 0 && ticketTypes.length > 0 && (
                          <div className="space-y-2 border-t border-gray-700 pt-3">
                            <p className="text-[11px] text-gray-400">
                              Generate claim links (raw token shown once)
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <select
                                value={draft.ticketTypeId}
                                onChange={(e) =>
                                  setAllocateDrafts((prev) => ({
                                    ...prev,
                                    [es.id]: { ...draft, ticketTypeId: e.target.value },
                                  }))
                                }
                                className={inputClass}
                              >
                                {ticketTypes.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                    {t.isComped ? ' (comp)' : ''}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="number"
                                min={1}
                                max={usage.remaining}
                                value={draft.count}
                                onChange={(e) =>
                                  setAllocateDrafts((prev) => ({
                                    ...prev,
                                    [es.id]: { ...draft, count: e.target.value },
                                  }))
                                }
                                className={inputClass}
                                placeholder="Count"
                              />
                              <input
                                type="number"
                                min={0}
                                value={draft.expiryDays}
                                onChange={(e) =>
                                  setAllocateDrafts((prev) => ({
                                    ...prev,
                                    [es.id]: { ...draft, expiryDays: e.target.value },
                                  }))
                                }
                                className={inputClass}
                                placeholder="Expiry days"
                              />
                            </div>
                            <button
                              type="button"
                              disabled={isPending}
                              onClick={() => {
                                const count = parseInt(draft.count || '0', 10);
                                const expiryDays = draft.expiryDays.trim()
                                  ? parseInt(draft.expiryDays, 10)
                                  : null;
                                if (!draft.ticketTypeId || !Number.isFinite(count) || count < 1)
                                  return;
                                // Capture fresh links before run() refreshes
                                void (async () => {
                                  const result = await allocateCompTicketsAction(slug, es.id, {
                                    ticketTypeId: draft.ticketTypeId,
                                    count,
                                    expiryDays:
                                      expiryDays != null &&
                                      Number.isFinite(expiryDays) &&
                                      expiryDays > 0
                                        ? expiryDays
                                        : null,
                                  });
                                  if (result.success && result.seats) {
                                    setFreshLinksBySponsor((prev) => ({
                                      ...prev,
                                      [es.id]: result.seats!.map((s) => ({
                                        id: s.id,
                                        claimUrl: s.claimUrl,
                                      })),
                                    }));
                                  }
                                  run(async () =>
                                    result.success
                                      ? { success: true }
                                      : { success: false, error: result.error }
                                  );
                                })();
                              }}
                              className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                            >
                              Generate links
                            </button>
                          </div>
                        )}
                        {fresh.length > 0 && (
                          <ul className="space-y-1">
                            {fresh.map((link) => (
                              <li key={link.id}>
                                <code className="block break-all rounded bg-gray-900 px-2 py-1 text-[10px] text-emerald-300">
                                  {link.claimUrl}
                                </code>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {eventSponsors.length === 0 && !showForm && (
        <EmptyState
          title="No sponsors yet"
          description="Add sold packages once a company commits to a level."
          action={
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add sponsor
            </button>
          }
        />
      )}
    </div>
  );
}

// ─── Inventory & revenue tracker ───────────────────────────

function TrackerTab({
  eventId,
  slug,
  items,
  kpis,
  showProspectusAvailability,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  items: InventoryItem[];
  kpis: InventoryKpis;
  showProspectusAvailability: boolean;
  run: RunFn;
  isPending: boolean;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const item of items) {
      init[`${item.itemKind}:${item.itemId}`] = String(item.committed);
    }
    return init;
  });

  // Keep drafts in sync when server data refreshes after save.
  const serverKey = items.map((i) => `${i.itemKind}:${i.itemId}:${i.committed}`).join('|');
  useEffect(() => {
    const next: Record<string, string> = {};
    for (const item of items) {
      next[`${item.itemKind}:${item.itemId}`] = String(item.committed);
    }
    setDrafts(next);
    // serverKey captures committed values so we only reset after a successful save refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: re-sync on server committed snapshot only
  }, [serverKey]);

  const pctLabel =
    kpis.soldThroughPct == null
      ? '—'
      : `${Math.round(kpis.soldThroughPct * 1000) / 10}%`;

  const inputClass =
    'w-20 rounded-lg border border-gray-600 bg-gray-800 px-2 py-1.5 text-sm text-white text-right focus:border-blue-500 focus:outline-none';

  const saveCommitted = (item: InventoryItem) => {
    const key = `${item.itemKind}:${item.itemId}`;
    const raw = drafts[key] ?? String(item.committed);
    const value = Math.max(0, Math.floor(Number(raw)));
    if (Number.isNaN(value)) return;
    if (value === item.committed) return;
    run(() => setInventoryCommitmentAction(slug, eventId, item.itemKind, item.itemId, value));
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="font-semibold text-white">Public prospectus availability</h3>
          <p className="text-xs text-gray-400 mt-1">
            When on, the public prospectus shows &quot;X of Y available&quot; / Sold out on levels and add-ons. Default is off.
          </p>
        </div>
        <label className="flex items-center gap-3 text-sm text-gray-200 shrink-0">
          <span className={showProspectusAvailability ? 'text-emerald-300' : 'text-gray-400'}>
            {showProspectusAvailability ? 'Showing availability' : 'Hidden'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={showProspectusAvailability}
            disabled={isPending}
            onClick={() =>
              run(() => setProspectusAvailabilityAction(slug, eventId, !showProspectusAvailability))
            }
            className={`relative h-7 w-12 rounded-full transition-colors ${
              showProspectusAvailability ? 'bg-blue-600' : 'bg-gray-600'
            } disabled:opacity-50`}
          >
            <span
              className={`absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white transition-transform ${
                showProspectusAvailability ? 'translate-x-5' : ''
              }`}
            />
          </button>
        </label>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Committed $" value={dollars(kpis.totalCommittedRevenue)} />
        <KpiCard label="Potential $" value={dollars(kpis.totalPotentialRevenue)} />
        <KpiCard label="Remaining opportunity" value={dollars(kpis.remainingOpportunity)} />
        <KpiCard label="Sold-through" value={pctLabel} />
      </div>

      <div className="rounded-xl border border-gray-700 bg-gray-800/60 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-700 text-left text-xs text-gray-400">
              <th className="px-4 py-3 font-medium">Item</th>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 font-medium text-right">Price</th>
              <th className="px-4 py-3 font-medium text-right">Capacity</th>
              <th className="px-4 py-3 font-medium text-right">Committed</th>
              <th className="px-4 py-3 font-medium text-right">Remaining</th>
              <th className="px-4 py-3 font-medium text-right">Committed $</th>
              <th className="px-4 py-3 font-medium text-right">Potential $</th>
              <th className="px-4 py-3 font-medium text-right">% Sold</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const key = `${item.itemKind}:${item.itemId}`;
              return (
                <tr key={key} className="border-b border-gray-800 last:border-0">
                  <td className="px-4 py-2.5 text-white font-medium">{item.name}</td>
                  <td className="px-4 py-2.5 text-gray-400">
                    {item.itemKind === 'TIER' ? 'Level' : 'Add-on'}
                    {item.price === 0 && (
                      <span className="ml-2 rounded-full bg-gray-700 px-1.5 py-0.5 text-[10px] text-gray-300">
                        Comped
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right text-blue-400">{dollars(item.price)}</td>
                  <td className="px-4 py-2.5 text-right text-gray-300">
                    {item.capacity == null ? 'open' : item.capacity}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <input
                      type="number"
                      min={0}
                      className={inputClass}
                      value={drafts[key] ?? String(item.committed)}
                      disabled={isPending}
                      onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
                      onBlur={() => saveCommitted(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label={`Committed count for ${item.name}`}
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-300">
                    {item.remaining == null ? '—' : item.remaining}
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-200">{dollars(item.committedRevenue)}</td>
                  <td className="px-4 py-2.5 text-right text-gray-200">
                    {item.potentialRevenue == null ? 'open' : dollars(item.potentialRevenue)}
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-300">
                    {item.pctSold == null ? '—' : `${Math.round(item.pctSold * 1000) / 10}%`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {items.length === 0 && (
          <p className="p-8 text-center text-gray-400 text-sm">
            No LEVEL tiers or active add-ons yet. Add levels and add-ons first; organizing sponsors are excluded from revenue tracking.
          </p>
        )}
      </div>
      <p className="text-xs text-gray-500">
        Committed is your forecast/pipeline (not live signups). Community Partner / $0 tiers show as $0 revenue and are excluded from sold-through %. Open (uncapped) levels show &quot;open&quot; for potential.
      </p>
    </div>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/60 px-4 py-3">
      <p className="text-xs text-gray-400">{label}</p>
      <p className="mt-1 text-lg font-semibold text-white tabular-nums">{value}</p>
    </div>
  );
}
