'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Award, Gift, Store, Building2, BarChart3, Ticket } from "lucide-react";
import { ErrorBanner } from "@/components/organizer";
import { type Props } from "./components/_shared";
import { LevelsTab } from "./components/levels-tab";
import { AddOnsTab } from "./components/addons-tab";
import { BoothsTab } from "./components/booths-tab";
import { SponsorsTab } from "./components/sponsors-tab";
import { TrackerTab } from "./components/tracker-tab";
import { EntitlementsTab } from "./components/entitlements-tab";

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
  const [tab, setTab] = useState<'levels' | 'addons' | 'entitlements' | 'booths' | 'sponsors' | 'tracker'>('levels');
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
    { key: 'entitlements' as const, label: 'Entitlements', icon: Ticket },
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
      {tab === 'entitlements' && <EntitlementsTab slug={slug} run={run} isPending={isPending} />}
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
