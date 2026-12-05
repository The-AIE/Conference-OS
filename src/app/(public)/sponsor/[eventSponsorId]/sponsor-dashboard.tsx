'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { boothStatusLabel } from '@/lib/booth-display-labels';
import {
  CheckSquare,
  Square,
  Store,
  Gift,
  Monitor,
  Plus,
  Trash2,
  ExternalLink,
  Clock,
  X,
  Ticket,
  ShieldCheck,
} from 'lucide-react';
import {
  shapeClaimedBenefits,
  type CompPassPartnerStatus,
} from '@/lib/sponsor-comp-passes';
import type { PartnerDiscountCodeView } from '@/lib/partner-discount-code';
import type { SuccessChecklist } from '@/lib/success-checklists';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
import {
  toggleBenefitAction,
  holdBoothAction,
  confirmBoothAction,
  releaseMyBoothAction,
  claimAddOnAction,
  saveVirtualBoothAction,
  addOfferAction,
  deleteOfferAction,
  addAssetAction,
  deleteAssetAction,
  allocateCompTicketsAction,
  revokeCompTicketAction,
  discloseConsenteeAttendeesAction,
} from './actions';
import type { DisclosableAttendee } from '@/lib/sponsor-consent';
import PartnerDiscountCodePanel from './partner-discount-code-panel';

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

type DashboardBooth = {
  id: string;
  boothNumber: string;
  sizeLabel: string;
  status: string;
  heldUntil: Date | null;
};

type PickableBooth = DashboardBooth & {
  price: number | null;
  isFree: boolean;
};

type DashboardBenefit = {
  id: string;
  name: string;
  description: string;
  quantity: number | null;
};

type DashboardPassesPanel = {
  issued: number;
  claimed: number;
  checkedIn: number;
  cancelled: number;
  unclaimed: number;
  revoked: number;
  unknown: number;
  summaryLabel: string;
  rows: Array<{
    id: string;
    ticketTypeName: string | null;
    partnerStatus: CompPassPartnerStatus;
    attendeeName: string | null;
    checkInAt: string | null;
    checkInLabel: string | null;
    canRevoke: boolean;
  }>;
};

type CompUsageView = {
  allotment: number;
  claimed: number;
  open: number;
  remaining: number;
  summaryLabel: string;
  tierTicketsIncluded: number;
  overrideAllotment?: number | null;
};

type TicketTypeOption = {
  id: string;
  name: string;
  isComped: boolean;
};

interface Props {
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

const dollars = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export default function SponsorDashboard({
  eventSponsor: es,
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
  const [freshLinks, setFreshLinks] = useState<
    Array<{ id: string; claimUrl: string }>
  >([]);
  const [allocateCount, setAllocateCount] = useState('1');
  const [allocateTicketTypeId, setAllocateTicketTypeId] = useState(
    () => ticketTypes.find((t) => t.isComped)?.id || ticketTypes[0]?.id || ''
  );
  const [allocateExpiryDays, setAllocateExpiryDays] = useState('30');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [disclosedAttendees, setDisclosedAttendees] = useState<
    DisclosableAttendee[] | null
  >(null);
  const [discloseMeta, setDiscloseMeta] = useState<{
    excludedCount: number;
    totalRegistrations: number;
    auditLogId: string;
  } | null>(null);

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) setError(result.error || 'Something went wrong');
      else router.refresh();
    });
  };

  const generateLinks = () => {
    setError(null);
    const count = parseInt(allocateCount || '0', 10);
    if (!allocateTicketTypeId) {
      setError('Choose a ticket type for the complimentary passes.');
      return;
    }
    if (!Number.isFinite(count) || count < 1) {
      setError('Enter how many claim links to generate (at least 1).');
      return;
    }
    const expiryDays = allocateExpiryDays.trim()
      ? parseInt(allocateExpiryDays, 10)
      : null;
    startTransition(async () => {
      const result = await allocateCompTicketsAction(es.id, {
        ticketTypeId: allocateTicketTypeId,
        count,
        expiryDays:
          expiryDays != null && Number.isFinite(expiryDays) && expiryDays > 0
            ? expiryDays
            : null,
      });
      if (!result.success) {
        setError(result.error || 'Could not generate claim links');
        return;
      }
      setFreshLinks(
        (result.seats || []).map((s) => ({ id: s.id, claimUrl: s.claimUrl }))
      );
      router.refresh();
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
      {(es.tier.boothIncluded || pickableBooths.length > 0) && (
        <section className="mt-10">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <Store className="h-5 w-5 text-[#0055FF]" /> Physical booth
          </h2>
          {es.tier.boothSizeOptions.length > 0 && (
            <p className="mt-1 text-sm text-gray-600">
              Your level includes a {es.tier.boothSizeOptions.join(' or ')} booth. Pick from what&apos;s available —
              a booth is held for 30 minutes while you confirm.
            </p>
          )}

          {myBooth ? (
            <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
              {myBooth.status === 'ASSIGNED' ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="font-medium text-gray-900">
                    Booth {myBooth.boothNumber} ({myBooth.sizeLabel}) is yours.
                  </p>
                  <button
                    disabled={isPending}
                    onClick={() => run(() => releaseMyBoothAction(es.id, myBooth.id))}
                    className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    Release booth
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="flex items-center gap-2 font-medium text-gray-900">
                    <Clock className="h-4 w-4 text-yellow-600" />
                    Booth {myBooth.boothNumber} ({myBooth.sizeLabel}) held until{' '}
                    {myBooth.heldUntil ? new Date(myBooth.heldUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}
                  </p>
                  <div className="flex gap-2">
                    <button
                      disabled={isPending}
                      onClick={() => run(() => confirmBoothAction(es.id, myBooth.id))}
                      className="rounded-md bg-[#0055FF] px-4 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50"
                    >
                      Confirm booth
                    </button>
                    <button
                      disabled={isPending}
                      onClick={() => run(() => releaseMyBoothAction(es.id, myBooth.id))}
                      className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                    >
                      Let it go
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <BoothPicker booths={pickableBooths} onPick={(id) => run(() => holdBoothAction(es.id, id))} isPending={isPending} />
          )}
        </section>
      )}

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
      <section className="mt-12 border-t border-gray-200 pt-10" aria-labelledby="passes-benefits-heading">
        <h2 id="passes-benefits-heading" className="flex items-center gap-2 text-lg font-semibold text-gray-900">
          <ShieldCheck className="h-5 w-5 text-[#0055FF]" /> Your passes &amp; benefits
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Private to you and the organizing team — claimed complimentary passes, venue check-in status, and which
          sponsorship benefits you&apos;ve marked as used. This never appears on your public booth page.
        </p>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Registered passes */}
          <div className="rounded-lg border border-gray-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-medium text-gray-900">
                <Ticket className="h-4 w-4 text-[#0055FF]" /> Registered passes
              </h3>
              <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-800">
                {compUsage.summaryLabel}
              </span>
            </div>
            <p className="mt-2 text-xs text-gray-500">
              Allotment {compUsage.allotment}
              {compUsage.overrideAllotment != null
                ? ` (organizer override; tier default ${compUsage.tierTicketsIncluded})`
                : ` from ${es.tier.name} tier`}
              {' · '}
              {compUsage.claimed} claimed · {compUsage.open} open links · {compUsage.remaining} remaining
            </p>

            {/* Generate claim links */}
            {compUsage.remaining > 0 && ticketTypes.length > 0 && (
              <div className="mt-4 space-y-2 rounded-md border border-blue-100 bg-blue-50/60 p-3">
                <p className="text-xs font-medium text-gray-800">Generate claim links</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <select
                    value={allocateTicketTypeId}
                    onChange={(e) => setAllocateTicketTypeId(e.target.value)}
                    className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                    aria-label="Ticket type for complimentary passes"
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
                    max={compUsage.remaining}
                    value={allocateCount}
                    onChange={(e) => setAllocateCount(e.target.value)}
                    className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                    aria-label="Number of claim links"
                    placeholder="Count"
                  />
                  <input
                    type="number"
                    min={0}
                    value={allocateExpiryDays}
                    onChange={(e) => setAllocateExpiryDays(e.target.value)}
                    className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                    aria-label="Link expiry in days (optional)"
                    placeholder="Expiry days"
                  />
                </div>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={generateLinks}
                  className="rounded-md bg-[#0055FF] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50"
                >
                  Generate {allocateCount || '1'} link
                  {parseInt(allocateCount || '1', 10) === 1 ? '' : 's'}
                </button>
                <p className="text-[11px] text-gray-500">
                  Each link can be claimed once. Share privately with booth staff or guests. Leave expiry empty
                  for no expiry, or set days from now (default 30).
                </p>
              </div>
            )}

            {freshLinks.length > 0 && (
              <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3">
                <p className="text-xs font-medium text-emerald-900">
                  New claim links (copy now — shown only once)
                </p>
                <ul className="mt-2 space-y-2">
                  {freshLinks.map((link) => (
                    <li key={link.id} className="flex items-start gap-2">
                      <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1 text-[11px] text-gray-800">
                        {link.claimUrl}
                      </code>
                      <button
                        type="button"
                        className="shrink-0 rounded border border-emerald-300 bg-white px-2 py-1 text-xs font-medium text-emerald-800"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(link.claimUrl);
                            setCopiedId(link.id);
                          } catch {
                            setError('Could not copy to clipboard');
                          }
                        }}
                      >
                        {copiedId === link.id ? 'Copied' : 'Copy'}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {passesPanel.rows.length === 0 ? (
              <p className="mt-4 text-sm text-gray-500">
                {compUsage.allotment === 0
                  ? 'This sponsorship has no complimentary-pass allotment yet. Ask the organizer to set tickets on your tier or override the allotment.'
                  : 'No claim links generated yet. Use Generate above to create seats within your allotment.'}
              </p>
            ) : (
              <>
                <p className="mt-4 text-sm font-medium text-gray-900" data-testid="comp-pass-summary">
                  {passesPanel.summaryLabel}
                </p>
                <ul className="mt-2 divide-y divide-gray-100">
                  {passesPanel.rows.map((pass) => (
                    <li key={pass.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900">
                          {pass.attendeeName ?? (pass.partnerStatus === 'unclaimed' ? 'Not yet claimed' : 'Registered attendee')}
                        </p>
                        <p className="text-xs text-gray-600">
                          {pass.ticketTypeName || 'Event pass'}
                          {pass.checkInLabel ? ` · checked in ${pass.checkInLabel}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <PartnerPassStatusBadge status={pass.partnerStatus} />
                        {pass.canRevoke && (
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => run(() => revokeCompTicketAction(es.id, pass.id))}
                            className="text-xs text-red-600 hover:underline disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-gray-500">
                  Check-ins at the venue appear here after the page reloads.
                </p>
              </>
            )}
            {passesPanel.revoked > 0 && (
              <p className="mt-3 text-xs text-gray-500">
                {passesPanel.revoked} revoked pass{passesPanel.revoked === 1 ? '' : 'es'} excluded from the claimed count.
              </p>
            )}
          </div>

          {/* Benefits claimed */}
          <div className="rounded-lg border border-gray-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-medium text-gray-900">
                <CheckSquare className="h-4 w-4 text-[#0055FF]" /> Benefits claimed
              </h3>
              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                {benefitsPanel.summaryLabel}
              </span>
            </div>
            {benefitsPanel.total === 0 ? (
              <p className="mt-4 text-sm text-gray-500">
                Benefit details are still being finalized for this tier.
              </p>
            ) : benefitsPanel.claimed.length === 0 ? (
              <p className="mt-4 text-sm text-gray-500">
                None claimed yet — use the checklist above to mark benefits as you use them ({benefitsPanel.done}/
                {benefitsPanel.total}).
              </p>
            ) : (
              <ul className="mt-4 space-y-2">
                {benefitsPanel.claimed.map((b) => (
                  <li key={b.id} className="flex items-start gap-2 text-sm text-gray-800">
                    <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <span>
                      {b.name}
                      {b.quantity ? ` × ${b.quantity}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {benefitsPanel.remaining.length > 0 && benefitsPanel.claimed.length > 0 && (
              <p className="mt-4 text-xs text-gray-500">
                {benefitsPanel.remaining.length} still open
                {benefitsPanel.remaining.length <= 4
                  ? `: ${benefitsPanel.remaining.map((b) => b.name).join(', ')}`
                  : ''}
                .
              </p>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}

function PartnerPassStatusBadge({ status }: { status: CompPassPartnerStatus }) {
  const styles: Record<CompPassPartnerStatus, string> = {
    checked_in: 'bg-emerald-100 text-emerald-800',
    claimed: 'bg-blue-100 text-blue-800',
    unclaimed: 'bg-gray-100 text-gray-700',
    cancelled: 'bg-red-100 text-red-700',
  };
  const label: Record<CompPassPartnerStatus, string> = {
    checked_in: 'Checked in',
    claimed: 'Claimed',
    unclaimed: 'Unclaimed',
    cancelled: 'Cancelled',
  };
  return (
    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}>
      {label[status]}
    </span>
  );
}

function BoothStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    AVAILABLE: 'bg-emerald-100 text-emerald-800',
    HELD: 'bg-amber-100 text-amber-800',
    ASSIGNED: 'bg-amber-100 text-amber-800',
    BLOCKED: 'bg-gray-200 text-gray-600',
  };
  return (
    <span
      className={`mt-1 block rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-tight ${
        styles[status] ?? 'bg-gray-100 text-gray-700'
      }`}
    >
      {boothStatusLabel(status)}
    </span>
  );
}

// ─── Booth picker grid ─────────────────────────────────────

function BoothPicker({
  booths,
  onPick,
  isPending,
}: {
  booths: PickableBooth[];
  onPick: (boothId: string) => void;
  isPending: boolean;
}) {
  const sizes = [...new Set(booths.map((b) => b.sizeLabel))];

  if (booths.length === 0) {
    return <p className="mt-4 text-sm text-gray-500">Booth inventory hasn&apos;t been published yet — check back soon.</p>;
  }

  return (
    <div className="mt-4 space-y-4">
      {sizes.map((size) => {
        const group = booths.filter((b) => b.sizeLabel === size);
        const freeCount = group.filter((b) => b.isFree).length;
        return (
          <div key={size} className="rounded-lg border border-gray-200 p-4">
            <h3 className="font-medium text-gray-900">
              {size} <span className="text-sm font-normal text-gray-500">— {freeCount} of {group.length} available</span>
            </h3>
            <div className="mt-3 grid grid-cols-5 gap-2 sm:grid-cols-8 md:grid-cols-10">
              {group.map((b) => {
                const free = b.isFree;
                return (
                  <button
                    key={b.id}
                    disabled={!free || isPending}
                    onClick={() => onPick(b.id)}
                    title={free ? `Hold booth ${b.boothNumber} (${boothStatusLabel(b.status)})` : `Booth ${b.boothNumber} (${boothStatusLabel(b.status)})`}
                    className={`rounded-md border px-1 py-2 text-center text-xs font-medium transition-colors ${
                      free
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-[#0055FF] hover:bg-blue-50'
                        : 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400'
                    }`}
                  >
                    {b.boothNumber}
                    <BoothStatusBadge status={b.status} />
                    {b.price ? <span className="block text-[10px]">+{dollars(b.price)}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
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
  run: (fn: () => Promise<{ success: boolean; error?: string }>) => void;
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
