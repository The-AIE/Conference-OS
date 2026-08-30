/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from "next/link";
import type { SponsorshipRevenueCockpitDto } from "@/lib/crm/sponsorship-revenue-cockpit-read";
import type { SponsorPortfolioRow } from "@/lib/crm/sponsorship-workspace-read";

const STAGE_ORDER: SponsorPortfolioRow["stage"][] = [
  "LEAD",
  "PROSPECT",
  "QUALIFIED",
  "PROPOSAL",
  "COMMITTED",
  "PAID",
  "LOST",
];

function formatAmount(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

function formatDate(value: string | null): string | null {
  if (!value) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-gray-700 bg-gray-950/40 p-4">
      <dt className="text-xs text-gray-400">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-white">
        {value}
      </dd>
      {hint ? <p className="mt-1 text-xs text-gray-500">{hint}</p> : null}
    </div>
  );
}

function gapLabel(gapCents: number | null): string {
  if (gapCents == null) return "Not set";
  if (gapCents === 0) return "On target";
  return gapCents > 0
    ? `${formatAmount(gapCents)} remaining`
    : `Ahead by ${formatAmount(Math.abs(gapCents))}`;
}

export default function SponsorshipRevenueCockpit({
  cockpit,
}: {
  cockpit: SponsorshipRevenueCockpitDto;
}) {
  const { workspace } = cockpit;
  const revenue =
    cockpit.revenue.status === "available" ? cockpit.revenue.value : null;
  const target =
    cockpit.target.status === "available" ? cockpit.target.value : null;
  const pipelinePath = `/organizer/events/${workspace.event.slug}/crm/pipeline`;
  const nextParams = new URLSearchParams({
    mode: "revenue",
    pageSize: String(workspace.portfolio.pageSize),
    portfolioCursor: workspace.portfolio.nextPortfolioCursor ?? "",
  });
  const nextHref = workspace.portfolio.nextPortfolioCursor
    ? `${pipelinePath}?${nextParams.toString()}`
    : null;

  const stageGroups = STAGE_ORDER.map((stage) => ({
    stage,
    deals: workspace.portfolio.rows.filter((deal) => deal.stage === stage),
  })).filter((group) => group.deals.length > 0);

  return (
    <div className="space-y-6">
      {cockpit.providerErrors.length > 0 ? (
        <div
          className="rounded-md border border-amber-700 bg-amber-950/30 px-4 py-3 text-sm text-amber-200"
          role="status"
          aria-live="polite"
        >
          Some revenue data is temporarily unavailable. Available sponsorship
          context remains visible.
        </div>
      ) : null}

      <section
        aria-labelledby="sponsorship-revenue-heading"
        className="scroll-mt-6"
      >
        <div className="mb-3">
          <h2
            id="sponsorship-revenue-heading"
            className="text-xl font-semibold"
          >
            Revenue cockpit
          </h2>
          <p className="text-sm text-gray-400">
            Event-level sponsorship actual, plan, and target. Pipeline amounts
            below are forecasts, not collected revenue.
          </p>
        </div>

        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi
            label="Sponsorship revenue (actual)"
            value={revenue ? formatAmount(revenue.actualCents) : "Unavailable"}
            hint="Paid LEVEL tiers plus paid add-ons"
          />
          <Kpi
            label="Sponsorship plan"
            value={revenue ? formatAmount(revenue.planCents) : "Unavailable"}
            hint="Inventory commitments or eligible open pipeline"
          />
          <Kpi
            label="Event sponsorship target"
            value={
              cockpit.target.status === "unavailable"
                ? "Unavailable"
                : target?.targetCents == null
                  ? "Not set"
                  : formatAmount(target.targetCents)
            }
            hint="One event-level goal; never a per-deal quota"
          />
          <Kpi
            label="Target gap"
            value={
              cockpit.target.status === "unavailable" || !revenue
                ? "Unavailable"
                : gapLabel(target?.gapCents ?? null)
            }
            hint={
              target?.pctToTarget == null
                ? undefined
                : `${Math.round(target.pctToTarget * 1000) / 10}% to target`
            }
          />
        </dl>
      </section>

      <section
        aria-labelledby="sponsorship-stage-heading"
        className="scroll-mt-6"
      >
        <div className="mb-3 flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-end sm:gap-4">
          <div>
            <h2
              id="sponsorship-stage-heading"
              className="text-xl font-semibold"
            >
              Qualified deals by stage
            </h2>
            <p className="text-sm text-gray-400">
              Amount and expected close come from each event-specific deal.
            </p>
          </div>
          <span className="text-sm text-gray-500">
            {workspace.portfolio.rows.length} shown
          </span>
        </div>

        {stageGroups.length === 0 ? (
          <div className="rounded-lg border border-gray-700 bg-gray-950/40 p-8 text-center text-gray-400">
            No qualified sponsorship deals yet.
          </div>
        ) : (
          <div className="space-y-4">
            {stageGroups.map(({ stage, deals }) => (
              <section
                key={stage}
                className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
                aria-labelledby={`sponsorship-stage-${stage.toLowerCase()}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3
                    id={`sponsorship-stage-${stage.toLowerCase()}`}
                    className="font-semibold text-gray-100"
                  >
                    {stage}
                  </h3>
                  <span className="text-xs text-gray-500">
                    {deals.length} deal{deals.length === 1 ? "" : "s"}
                  </span>
                </div>
                <ul className="mt-2 divide-y divide-gray-800">
                  {deals.map((deal) => {
                    const expectedClose = formatDate(deal.expectedCloseAt);
                    return (
                      <li
                        key={deal.id}
                        className="flex min-w-0 flex-col items-start justify-between gap-3 py-3 sm:flex-row sm:items-center"
                      >
                        <div className="min-w-0">
                          <Link
                            href={deal.href}
                            className="break-words font-medium text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                          >
                            {deal.companyName}
                          </Link>
                          <p className="mt-1 text-xs text-gray-500">
                            {deal.paid
                              ? "Payment recorded"
                              : "Payment not recorded"}
                            {expectedClose
                              ? ` · Expected close ${expectedClose}`
                              : ""}
                          </p>
                        </div>
                        <div className="text-left sm:text-right">
                          <p className="font-medium tabular-nums text-gray-100">
                            {deal.amountCents == null
                              ? "Amount not set"
                              : formatAmount(deal.amountCents)}
                          </p>
                          <p className="text-xs text-gray-500">
                            Pipeline amount
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}

        {workspace.portfolio.hasMore && nextHref ? (
          <div className="mt-4 flex justify-end">
            <Link
              href={nextHref}
              className="inline-flex min-h-11 items-center rounded-md border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:border-blue-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              Next sponsorships
            </Link>
          </div>
        ) : null}
      </section>
    </div>
  );
}
