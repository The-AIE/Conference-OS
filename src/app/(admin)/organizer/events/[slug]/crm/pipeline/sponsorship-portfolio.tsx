/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import SponsorInvoiceIndicator from "@/components/organizer/sponsor-invoice-indicator";
import Link from "next/link";
import type {
  SponsorPortfolioRow,
  SponsorshipWorkspaceDto,
} from "@/lib/crm/sponsorship-workspace-read";

function formatAmount(cents: number | null): string | null {
  if (cents == null) return null;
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

function PortfolioCard({ deal }: { deal: SponsorPortfolioRow }) {
  const amount = formatAmount(deal.amountCents);
  const expectedClose = formatDate(deal.expectedCloseAt);

  return (
    <li className="min-w-0 overflow-hidden rounded-lg border border-gray-700 bg-gray-950/40 p-4">
      <div className="flex min-w-0 flex-col items-start justify-between gap-3 sm:flex-row">
        <div className="min-w-0">
          <Link
            href={deal.href}
            className="break-words text-lg font-semibold text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {deal.companyName}
          </Link>
          <p className="mt-1 break-words text-sm text-gray-400">
            {deal.tierName} · {deal.stage}
            {amount ? ` · ${amount} pipeline amount` : ""}
          </p>
          <SponsorInvoiceIndicator paid={deal.paid} invoiceSentDate={deal.invoiceSentDate} />
          {expectedClose ? (
            <p className="mt-1 text-xs text-gray-500">
              Expected close {expectedClose}
            </p>
          ) : null}
        </div>
        <span
          className={
            deal.paid
              ? "shrink-0 rounded-full bg-emerald-950 px-2 py-1 text-xs text-emerald-300"
              : "shrink-0 rounded-full bg-gray-800 px-2 py-1 text-xs text-gray-300"
          }
        >
          {deal.paid ? "Payment recorded" : "Payment not recorded"}
        </span>
      </div>

      {deal.primaryContact.name || deal.primaryContact.email ? (
        <p className="mt-3 break-words text-sm text-gray-300 [overflow-wrap:anywhere]">
          {[deal.primaryContact.name, deal.primaryContact.email]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}

      <div className="mt-3 flex min-w-0 flex-wrap gap-2 text-xs">
        {deal.tasks.status === "available" ? (
          <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
            {deal.tasks.value.openCount} open task
            {deal.tasks.value.openCount === 1 ? "" : "s"}
          </span>
        ) : (
          <span className="rounded bg-amber-950/50 px-2 py-1 text-amber-300">
            Tasks unavailable
          </span>
        )}
        {deal.conversation.status === "available" ? (
          <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
            {deal.conversation.value.complete ? "" : "At least "}
            {deal.conversation.value.openCaseCount} open sponsor case
            {deal.conversation.value.openCaseCount === 1 ? "" : "s"}
          </span>
        ) : (
          <span className="rounded bg-amber-950/50 px-2 py-1 text-amber-300">
            Sponsor cases unavailable
          </span>
        )}
        {deal.tags.status === "available" ? (
          deal.tags.value.map((tag) => (
            <span
              key={tag}
              className="rounded bg-blue-950/60 px-2 py-1 text-blue-200"
            >
              {tag}
            </span>
          ))
        ) : (
          <span className="rounded bg-amber-950/50 px-2 py-1 text-amber-300">
            Tags unavailable
          </span>
        )}
      </div>

      {deal.conversation.status === "available" &&
      deal.conversation.value.latestCase ? (
        <p className="mt-3 min-w-0 break-words text-sm text-gray-400">
          Latest:{" "}
          <Link
            href={deal.conversation.value.latestCase.href}
            className="text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Case #{deal.conversation.value.latestCase.number} —{" "}
            {deal.conversation.value.latestCase.subject}
          </Link>
        </p>
      ) : null}
    </li>
  );
}

export default function SponsorshipPortfolio({
  workspace,
}: {
  workspace: SponsorshipWorkspaceDto;
}) {
  const pipelinePath = `/organizer/events/${workspace.event.slug}/crm/pipeline`;
  const unqualified =
    workspace.supportCandidates.status === "available"
      ? workspace.supportCandidates.value
      : null;
  const nextPortfolioParams = new URLSearchParams({
    pageSize: String(workspace.portfolio.pageSize),
    portfolioCursor: workspace.portfolio.nextPortfolioCursor ?? "",
    ...(unqualified
      ? {
          unqualifiedPageSize: String(unqualified.unqualifiedPageSize),
          ...(unqualified.cursor
            ? { unqualifiedCursor: unqualified.cursor }
            : {}),
        }
      : {}),
  });
  const nextPortfolioHref = workspace.portfolio.nextPortfolioCursor
    ? `${pipelinePath}?${nextPortfolioParams.toString()}`
    : null;
  const nextUnqualifiedParams = unqualified
    ? new URLSearchParams({
        unqualifiedPageSize: String(unqualified.unqualifiedPageSize),
        unqualifiedCursor: unqualified.nextUnqualifiedCursor ?? "",
        pageSize: String(workspace.portfolio.pageSize),
        ...(workspace.portfolio.cursor
          ? { portfolioCursor: workspace.portfolio.cursor }
          : {}),
      })
    : null;
  const nextUnqualifiedHref = unqualified?.nextUnqualifiedCursor
    ? `${pipelinePath}?${nextUnqualifiedParams?.toString()}`
    : null;

  return (
    <div className="space-y-6">
      {workspace.providerErrors.length > 0 ? (
        <div
          className="rounded-md border border-amber-700 bg-amber-950/30 px-4 py-3 text-sm text-amber-200"
          role="status"
          aria-live="polite"
        >
          Some workspace data is temporarily unavailable. Available deal data is
          still shown below.
        </div>
      ) : null}

      {unqualified && unqualified.unlinked.length > 0 ? (
        <section
          className="scroll-mt-6 rounded-lg border border-amber-700 bg-amber-950/20 p-4"
          aria-labelledby="unlinked-sponsor-cases"
        >
          <h2
            id="unlinked-sponsor-cases"
            className="text-lg font-semibold text-amber-200"
          >
            Sponsor inquiries needing a link
          </h2>
          <p className="mt-1 text-sm text-amber-100/70">
            These cases were not attached to a deal because the event-scoped
            match was missing, invalid, conflicting, or ambiguous.
          </p>
          <ul className="mt-3 space-y-2">
            {unqualified.unlinked.map((supportCase) => (
              <li
                key={supportCase.id}
                className="flex min-w-0 flex-col gap-1 text-sm text-gray-300 sm:block"
              >
                <Link
                  href={supportCase.href}
                  className="break-words text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Case #{supportCase.number} — {supportCase.subject}
                </Link>
                <span className="break-words text-gray-500 [overflow-wrap:anywhere] sm:ml-1">
                  <span aria-hidden="true">· </span>
                  {supportCase.fromName ?? supportCase.fromEmail} ·{" "}
                  {supportCase.resolution.replaceAll("_", " ")}
                </span>
              </li>
            ))}
          </ul>
          {unqualified.hasMore && nextUnqualifiedHref ? (
            <div className="mt-3 flex items-center justify-between gap-3 text-xs text-amber-300">
              <span>
                Showing {unqualified.unlinked.length} inquiries on this page.
              </span>
              <Link
                href={nextUnqualifiedHref}
                className="inline-flex min-h-11 items-center rounded border border-amber-700 px-3 py-2 text-amber-100 hover:border-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                Next inquiries
              </Link>
            </div>
          ) : null}
        </section>
      ) : null}

      <section
        aria-labelledby="sponsor-portfolio-heading"
        className="scroll-mt-6"
      >
        <div className="mb-3 flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-end sm:gap-4">
          <div>
            <h2
              id="sponsor-portfolio-heading"
              className="text-xl font-semibold"
            >
              Sponsorship portfolio
            </h2>
            <p className="text-sm text-gray-400">
              Each row is one event-specific sponsor deal.
            </p>
          </div>
          <span className="text-sm text-gray-500">
            {workspace.portfolio.rows.length} shown
          </span>
        </div>

        {workspace.portfolio.rows.length === 0 ? (
          <div className="rounded-lg border border-gray-700 bg-gray-950/40 p-8 text-center text-gray-400">
            No event sponsorship deals yet.
          </div>
        ) : (
          <ul className="space-y-3">
            {workspace.portfolio.rows.map((deal) => (
              <PortfolioCard key={deal.id} deal={deal} />
            ))}
          </ul>
        )}

        {workspace.portfolio.hasMore && nextPortfolioHref ? (
          <div className="mt-4 flex justify-end">
            <Link
              href={nextPortfolioHref}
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
