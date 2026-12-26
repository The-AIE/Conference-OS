'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import SponsorInvoiceEditor from "@/components/organizer/sponsor-invoice-editor";
import { useMemo, useState } from "react";
import { Plus, Trash2, Check, X, CheckSquare, Square, Mail } from "lucide-react";
import { computeEffectiveBenefits } from "@/lib/sponsorship-effective-benefits";
import { BoothPurchaseToggle } from "./booth-purchase-toggle";
import { boothPurchaseIds } from "@/lib/sponsor-booth-eligibility";
import { assignAddOnAction, removeAddOnAssignmentAction, addSponsorAction, addSponsorContactAction, updateSponsorContactAction, deleteSponsorContactAction, setEventSponsorLogoAction, setSponsorPaidAction, removeSponsorAction, setBenefitStatusAction, setCompAllotmentOverrideAction, allocateCompTicketsAction } from "../actions";
import { invitePartnerToOnboardingAction } from "../invite-actions";
import { EmptyState } from "@/components/organizer";
import { HostedImageField } from "@/components/hosted-image-field";
import OrgPartnerContactsPanel from "@/components/organizer/org-partner-contacts-panel";
import { resolvePrimaryContact } from "@/lib/org-partner-contacts-core";
import { seededBadgeLabel } from "@/lib/seed-provenance";
import { dollars, emptySponsorForm, type TierFull, type AddOnFull, type EventSponsorFull, type CompUsageView, type TicketTypeOption, type RunFn } from "./_shared";
import { useSyncedState } from "@/lib/hooks/use-synced-state";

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
  const [logoUrl, setLogoUrl] = useSyncedState(initialUrl);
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

export function SponsorsTab({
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

  // Build the event-wide benefit catalog to combine tier and purchased add-on entitlements.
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
                  <SponsorInvoiceEditor eventId={eventId} slug={slug} eventSponsorId={es.id} invoiceSentDate={es.invoiceSentDate} invoiceReference={es.invoiceReference} />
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
                          <li key={p.id} className="flex flex-wrap gap-2 items-center justify-between rounded-lg bg-gray-900/50 px-3 py-1.5">
                            <span className="text-sm text-white">
                              {p.addOn.name} <span className="text-gray-500 text-xs">{dollars(p.addOn.price)}</span>
                            </span>
                            <BoothPurchaseToggle
                              slug={slug}
                              eventSponsorId={es.id}
                              purchase={p}
                              enabled={boothPurchaseIds(es.customBenefits).includes(p.id)}
                              disabled={isPending}
                              run={run}
                            />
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
                  {/* Show the sponsor's comp-ticket allotment and usage. */}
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
