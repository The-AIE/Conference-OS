'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  CheckSquare, Square, Gift, Monitor,
  Plus,
  Trash2,
  ExternalLink,
  X,
  ShieldCheck,
} from 'lucide-react';
import { shapeClaimedBenefits } from '@/lib/sponsor-comp-passes';
import type { PartnerDiscountCodeView } from '@/lib/partner-discount-code';
import type { SuccessChecklist } from '@/lib/success-checklists';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
import {
  toggleBenefitAction,
  claimAddOnAction,
  saveVirtualBoothAction,
  addOfferAction,
  deleteOfferAction,
  addAssetAction,
  deleteAssetAction,
  discloseConsenteeAttendeesAction,
} from './actions';
import type { DisclosableAttendee } from '@/lib/sponsor-consent';
import PartnerDiscountCodePanel from './partner-discount-code-panel';
import SponsorBoothPanel, { dollars } from './sponsor-booth-panel';
import SponsorPassesPanel from './sponsor-passes-panel';

type EventSponsorDashboardView = {
  id: string;
  paid?: boolean;
  event: {
    name: string;
    slug: string;
  };
  sponsor: { companyName: string };
  tier: {
    name: string;
    boothIncluded: boolean;
    boothSizeOptions: string[];
    benefitItems: Array<{ id: string }>;
  };
  benefitStatuses: Array<{ benefitId: string; completed: boolean }>;
  addOns: Array<{
    id: string;
    addOnId: string;
    paid?: boolean;
    addOn: { name: string; description: string | null; price: number };
  }>;
  virtualBooth: {
    headline: string | null;
    body: string | null;
    videoUrl: string | null;
    isPublished: boolean;
    offers: Array<{
      id: string;
      title: string;
      description: string | null;
      url: string;
      ctaLabel: string;
    }>;
    assets: Array<{
      id: string;
      kind: string;
      title: string | null;
      url: string;
    }>;
  } | null;
};

type AddOnView = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  inventory: number;
  purchaseCount: number;
};

type DashboardBenefit = {
  id: string;
  name: string;
  description: string;
  quantity: number | null;
};

import type {
  CompUsageView,
  DashboardBooth,
  DashboardPassesPanel,
  PickableBooth,
  RunPortalAction,
  TicketTypeOption,
} from './sponsor-dashboard-types';

interface Props {
  companyProfile?: React.ReactNode;
  eventSponsor: EventSponsorDashboardView;
  /** Receive the sponsor success checklist assembled from page-level state. */
  successChecklist?: SuccessChecklist | null;
  myBooth: DashboardBooth | null;
  pickableBooths: PickableBooth[];
  addOns: AddOnView[];
  /** Combine tier entitlements with benefits granted by add-ons. */
  effectiveBenefits: DashboardBenefit[];
  /**
   * Private passes inventory — loaded server-side for the owning sponsor only.
   * Never render this on the public booth page.
   */
  passesPanel: DashboardPassesPanel;
  /** Track the comp allotment alongside claimed and remaining counts. */
  compUsage: CompUsageView;
  ticketTypes: TicketTypeOption[];
  partnerDiscount?: PartnerDiscountCodeView | null;
  /** Public partner page, set only when it applies the code; null in demo preview. */
  partnerPagePath?: string | null;
  /** Registration link carrying the code when the partner page does not apply it. */
  registerLinkPath?: string | null;
  /** Public booth page; never a name slug another sponsor could resolve to. */
  boothPath: string;
}

export default function SponsorDashboard({
  eventSponsor: es,
  companyProfile,
  successChecklist = null,
  myBooth,
  pickableBooths,
  addOns,
  effectiveBenefits,
  passesPanel,
  compUsage,
  ticketTypes,
  partnerDiscount = null,
  partnerPagePath = null,
  registerLinkPath = null,
  boothPath,
}: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [disclosedAttendees, setDisclosedAttendees] = useState<
    DisclosableAttendee[] | null
  >(null);
  const [discloseMeta, setDiscloseMeta] = useState<{
    excludedCount: number;
    totalRegistrations: number;
    auditLogId: string;
  } | null>(null);

  const run: RunPortalAction = (fn) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) setError(result.error || 'Something went wrong');
      else router.refresh();
    });
  };

  const statusByBenefit = new Map(es.benefitStatuses.map((s) => [s.benefitId, s]));
  const tierBenefitIds = new Set(es.tier.benefitItems.map((b) => b.id));
  const done = effectiveBenefits.filter((b) => statusByBenefit.get(b.id)?.completed).length;
  const completedByBenefitId = new Map(
    es.benefitStatuses.map((s) => [s.benefitId, s.completed])
  );
  const benefitsPanel = shapeClaimedBenefits(effectiveBenefits, completedByBenefitId);

  const inputClass =
    'w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-[#0055FF] focus:outline-none';

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-12 sm:px-6">
      <Link href="/sponsor" className="text-sm text-[#0055FF] hover:underline">
        ← All sponsorships
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-bold tracking-tight text-gray-900">{es.event.name}</h1>
        <span className="rounded-full bg-blue-100 px-3 py-1 text-sm font-medium text-blue-800">{es.tier.name} sponsor</span>
        {es.paid === true ? (
          <span className="rounded-full bg-emerald-100 px-3 py-1 text-sm font-medium text-emerald-800">Paid</span>
        ) : es.paid === false ? (
          <span className="rounded-full bg-orange-100 px-3 py-1 text-sm font-medium text-orange-800">Payment pending</span>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-gray-600">
        {es.sponsor.companyName} · benefits used: {done}/{effectiveBenefits.length}
        {myBooth ? ` · booth ${myBooth.boothNumber} (${myBooth.sizeLabel})` : ''}
      </p>

      {companyProfile}

      {partnerDiscount ? <PartnerDiscountCodePanel discount={partnerDiscount} partnerPagePath={partnerPagePath} registerLinkPath={registerLinkPath} /> : null}

      {successChecklist ? (
        <div className="mt-8">
          <SuccessChecklistPanel checklist={successChecklist} />
        </div>
      ) : null}

      {error && (
        <div className="mt-4 flex items-center justify-between rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <button onClick={() => setError(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ── Consent-gated attendee list (#201) ─────────── */}
      <section className="mt-10 rounded-lg border border-gray-200 bg-white p-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
          <ShieldCheck className="h-5 w-5 text-[#0055FF]" /> Consented attendee list
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Only attendees who explicitly opted in to sponsor data sharing appear
          here. Withdrawn consent is honored immediately. Every download is
          recorded in the audit trail.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                const result = await discloseConsenteeAttendeesAction(es.id);
                if (!result.success) {
                  setError(result.error || 'Could not load consented attendees');
                  return;
                }
                setDisclosedAttendees(result.attendees || []);
                setDiscloseMeta({
                  excludedCount: result.excludedCount ?? 0,
                  totalRegistrations: result.totalRegistrations ?? 0,
                  auditLogId: result.auditLogId || '',
                });
                if (result.csv) {
                  const blob = new Blob([result.csv], {
                    type: 'text/csv;charset=utf-8',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${es.event.slug}-consented-attendees.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }
              });
            }}
            className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {isPending ? 'Loading…' : 'View & download consented list'}
          </button>
        </div>
        {discloseMeta && (
          <p className="mt-3 text-xs text-gray-500">
            Showing {disclosedAttendees?.length ?? 0} consented of{' '}
            {discloseMeta.totalRegistrations} registrations (
            {discloseMeta.excludedCount} excluded without active consent). Audit
            id: {discloseMeta.auditLogId || '—'}
          </p>
        )}
        {disclosedAttendees && disclosedAttendees.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b text-xs uppercase text-gray-500">
                <tr>
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Email</th>
                  <th className="py-2 pr-3">Organization</th>
                  <th className="py-2">Title</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {disclosedAttendees.map((a) => (
                  <tr key={a.registrationId}>
                    <td className="py-2 pr-3 font-medium text-gray-900">
                      {a.firstName} {a.lastName}
                    </td>
                    <td className="py-2 pr-3 text-gray-700">{a.email}</td>
                    <td className="py-2 pr-3 text-gray-700">
                      {a.organization || '—'}
                    </td>
                    <td className="py-2 text-gray-700">{a.jobTitle || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {disclosedAttendees && disclosedAttendees.length === 0 && (
          <p className="mt-3 text-sm text-gray-600">
            No attendees have active sponsor data-sharing consent yet.
          </p>
        )}
      </section>

      {/* ── Benefits checklist ─────────────────────────── */}
      <section className="mt-10">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
          <CheckSquare className="h-5 w-5 text-[#0055FF]" /> Your benefits
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Everything included in your {es.tier.name} sponsorship
          {es.addOns.length > 0 ? ' and purchased add-ons' : ''}. Check items off as you use them so both you and the
          organizing team can see what&apos;s left on the table.
        </p>
        <ul className="mt-4 divide-y divide-gray-100 rounded-lg border border-gray-200">
          {effectiveBenefits.length === 0 && (
            <li className="px-4 py-6 text-sm text-gray-500">Benefit details are being finalized — check back soon.</li>
          )}
          {effectiveBenefits.map((b) => {
            const completed = !!statusByBenefit.get(b.id)?.completed;
            const fromAddOnOnly = !tierBenefitIds.has(b.id);
            return (
              <li key={b.id}>
                <button
                  disabled={isPending}
                  onClick={() => run(() => toggleBenefitAction(es.id, b.id, !completed))}
                  className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-gray-50"
                >
                  {completed ? (
                    <CheckSquare className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  ) : (
                    <Square className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" />
                  )}
                  <span>
                    <span className={`font-medium ${completed ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
                      {b.name}
                      {b.quantity ? ` × ${b.quantity}` : ''}
                    </span>
                    <span className="block text-sm text-gray-600">{b.description}</span>
                    {fromAddOnOnly && (
                      <span className="mt-0.5 block text-xs font-medium text-amber-700">Via add-on purchase</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {/* ── Add-ons ────────────────────────────────────── */}
      <section className="mt-10">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
          <Gift className="h-5 w-5 text-[#0055FF]" /> Add-on sponsorships
        </h2>
        {es.addOns.length > 0 && (
          <ul className="mt-4 space-y-2">
            {es.addOns.map((p) => (
              <li key={p.id} className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
                <div>
                  <p className="font-medium text-gray-900">{p.addOn.name}</p>
                  {p.addOn.description && <p className="text-sm text-gray-600">{p.addOn.description}</p>}
                </div>
                <span className="text-sm font-medium text-gray-700">
                  {dollars(p.addOn.price)}
                  {p.paid !== undefined
                    ? p.paid
                      ? ' · paid'
                      : ' · invoiced'
                    : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
        {(() => {
          const available = addOns.filter(
            (a) => !es.addOns.some((p) => p.addOnId === a.id) && a.purchaseCount < a.inventory
          );
          if (available.length === 0) return es.addOns.length === 0 ? (
            <p className="mt-3 text-sm text-gray-500">All add-on sponsorships are currently taken.</p>
          ) : null;
          return (
            <div className="mt-4">
              <p className="text-sm text-gray-600">Still available — first come, first served:</p>
              <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {available.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-4 py-3">
                    <div>
                      <p className="font-medium text-gray-900">{a.name}</p>
                      {a.description && <p className="text-xs text-gray-600">{a.description}</p>}
                      <p className="text-sm font-medium text-[#0055FF]">{dollars(a.price)}</p>
                    </div>
                    <button
                      disabled={isPending}
                      onClick={() => run(() => claimAddOnAction(es.id, a.id))}
                      className="shrink-0 rounded-md bg-[#0055FF] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50"
                    >
                      Claim
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })()}
      </section>

      {/* ── Physical booth picker ──────────────────────── */}
      <SponsorBoothPanel
        eventSponsorId={es.id}
        boothIncluded={es.tier.boothIncluded}
        boothSizeOptions={es.tier.boothSizeOptions}
        myBooth={myBooth}
        pickableBooths={pickableBooths}
        isPending={isPending}
        run={run}
      />

      {/* ── Virtual booth ──────────────────────────────── */}
      <section className="mt-10">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <Monitor className="h-5 w-5 text-[#0055FF]" /> Virtual tradeshow booth
          </h2>
          <Link
            href={boothPath}
            target="_blank"
            className="flex items-center gap-1 text-sm text-[#0055FF] hover:underline"
          >
            View public page <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </div>
        <p className="mt-1 text-sm text-gray-600">
          This is your page on the event site: add your story, assets, and up to three offers — a white paper sign-up,
          a webinar, or any URL you want to drive traffic to.
        </p>
        <VirtualBoothEditor es={es} run={run} isPending={isPending} inputClass={inputClass} />
      </section>

      {/* ── Private: passes & benefits (owner-only portal) ─ */}
      <SponsorPassesPanel
        eventSponsorId={es.id}
        tierName={es.tier.name}
        passesPanel={passesPanel}
        compUsage={compUsage}
        ticketTypes={ticketTypes}
        benefitsPanel={benefitsPanel}
        isPending={isPending}
        startTransition={startTransition}
        run={run}
        setError={setError}
      />
    </main>
  );
}

// ─── Virtual booth editor ──────────────────────────────────

function VirtualBoothEditor({
  es,
  run,
  isPending,
  inputClass,
}: {
  es: EventSponsorDashboardView;
  run: RunPortalAction;
  isPending: boolean;
  inputClass: string;
}) {
  const vb = es.virtualBooth;
  const [form, setForm] = useState({
    headline: vb?.headline || '',
    body: vb?.body || '',
    videoUrl: vb?.videoUrl || '',
    isPublished: vb?.isPublished ?? true,
  });
  const [offerForm, setOfferForm] = useState({ title: '', description: '', url: '', ctaLabel: 'Learn more' });
  const [showOfferForm, setShowOfferForm] = useState(false);
  const [assetForm, setAssetForm] = useState({ kind: 'IMAGE' as 'IMAGE' | 'VIDEO' | 'PDF' | 'LINK', title: '', url: '' });
  const [showAssetForm, setShowAssetForm] = useState(false);

  const offers = vb?.offers ?? [];
  const assets = vb?.assets ?? [];

  return (
    <div className="mt-4 space-y-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() =>
            saveVirtualBoothAction(es.id, {
              headline: form.headline || null,
              body: form.body || null,
              videoUrl: form.videoUrl || null,
              isPublished: form.isPublished,
            })
          );
        }}
        className="space-y-3 rounded-lg border border-gray-200 p-4"
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-700">Headline</label>
          <input
            value={form.headline}
            onChange={(e) => setForm({ ...form, headline: e.target.value })}
            className={inputClass}
            placeholder="What you want attendees to know first"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-700">About / pitch</label>
          <textarea
            value={form.body}
            onChange={(e) => setForm({ ...form, body: e.target.value })}
            className={inputClass}
            rows={4}
            placeholder="Tell attendees what you do and why to stop by"
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">Video URL (optional)</label>
            <input
              value={form.videoUrl}
              onChange={(e) => setForm({ ...form, videoUrl: e.target.value })}
              className={inputClass}
              placeholder="https://youtube.com/…"
            />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={form.isPublished}
                onChange={(e) => setForm({ ...form, isPublished: e.target.checked })}
              />
              Published on the event site
            </label>
          </div>
        </div>
        <button
          type="submit"
          disabled={isPending}
          className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50"
        >
          Save booth
        </button>
      </form>

      {/* Offers */}
      <div className="rounded-lg border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <h3 className="font-medium text-gray-900">Offers ({offers.length}/3)</h3>
          {offers.length < 3 && (
            <button
              onClick={() => setShowOfferForm(!showOfferForm)}
              className="flex items-center gap-1 text-sm font-medium text-[#0055FF] hover:underline"
            >
              <Plus className="h-4 w-4" /> Add offer
            </button>
          )}
        </div>
        <p className="mt-1 text-xs text-gray-500">
          Up to three calls to action — white paper sign-up, webinar registration, demo booking, anything with a URL.
        </p>
        {offers.length > 0 && (
          <ul className="mt-3 space-y-2">
            {offers.map((o) => (
              <li key={o.id} className="flex items-start justify-between gap-3 rounded-md bg-gray-50 px-3 py-2">
                <div>
                  <p className="text-sm font-medium text-gray-900">{o.title}</p>
                  {o.description && <p className="text-xs text-gray-600">{o.description}</p>}
                  <a href={o.url} target="_blank" rel="noreferrer" className="text-xs text-[#0055FF] hover:underline">
                    {o.ctaLabel} → {o.url}
                  </a>
                </div>
                <button
                  disabled={isPending}
                  onClick={() => run(() => deleteOfferAction(es.id, o.id))}
                  className="text-gray-400 hover:text-red-500"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {showOfferForm && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() =>
                addOfferAction(es.id, {
                  title: offerForm.title,
                  description: offerForm.description || null,
                  url: offerForm.url,
                  ctaLabel: offerForm.ctaLabel || 'Learn more',
                })
              );
              setShowOfferForm(false);
              setOfferForm({ title: '', description: '', url: '', ctaLabel: 'Learn more' });
            }}
            className="mt-3 space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input required value={offerForm.title} onChange={(e) => setOfferForm({ ...offerForm, title: e.target.value })} className={inputClass} placeholder="Offer title (e.g. Free AI readiness white paper)" />
              <input required type="url" value={offerForm.url} onChange={(e) => setOfferForm({ ...offerForm, url: e.target.value })} className={inputClass} placeholder="https://…" />
              <input value={offerForm.ctaLabel} onChange={(e) => setOfferForm({ ...offerForm, ctaLabel: e.target.value })} className={inputClass} placeholder="Button label" />
              <input value={offerForm.description} onChange={(e) => setOfferForm({ ...offerForm, description: e.target.value })} className={inputClass} placeholder="One-line description (optional)" />
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={isPending} className="rounded-md bg-[#0055FF] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50">
                Add
              </button>
              <button type="button" onClick={() => setShowOfferForm(false)} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700">
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Assets */}
      <div className="rounded-lg border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <h3 className="font-medium text-gray-900">Booth assets</h3>
          <button onClick={() => setShowAssetForm(!showAssetForm)} className="flex items-center gap-1 text-sm font-medium text-[#0055FF] hover:underline">
            <Plus className="h-4 w-4" /> Add asset
          </button>
        </div>
        <p className="mt-1 text-xs text-gray-500">Images, videos, PDFs, and links shown on your sponsor page.</p>
        {assets.length > 0 && (
          <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {assets.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900">
                    {a.title || a.kind.toLowerCase()}
                    <span className="ml-2 rounded bg-gray-200 px-1.5 py-0.5 text-[10px] uppercase text-gray-600">{a.kind}</span>
                  </p>
                  <a href={a.url} target="_blank" rel="noreferrer" className="block truncate text-xs text-[#0055FF] hover:underline">
                    {a.url}
                  </a>
                </div>
                <button disabled={isPending} onClick={() => run(() => deleteAssetAction(es.id, a.id))} className="shrink-0 text-gray-400 hover:text-red-500">
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {showAssetForm && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() => addAssetAction(es.id, { kind: assetForm.kind, title: assetForm.title || null, url: assetForm.url }));
              setShowAssetForm(false);
              setAssetForm({ kind: 'IMAGE', title: '', url: '' });
            }}
            className="mt-3 space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select value={assetForm.kind} onChange={(e) => setAssetForm({ ...assetForm, kind: e.target.value as 'IMAGE' | 'VIDEO' | 'PDF' | 'LINK' })} className={inputClass}>
                <option value="IMAGE">Image</option>
                <option value="VIDEO">Video</option>
                <option value="PDF">PDF</option>
                <option value="LINK">Link</option>
              </select>
              <input value={assetForm.title} onChange={(e) => setAssetForm({ ...assetForm, title: e.target.value })} className={inputClass} placeholder="Title (optional)" />
              <input required type="url" value={assetForm.url} onChange={(e) => setAssetForm({ ...assetForm, url: e.target.value })} className={inputClass} placeholder="https://…" />
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={isPending} className="rounded-md bg-[#0055FF] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50">
                Add
              </button>
              <button type="button" onClick={() => setShowAssetForm(false)} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700">
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
