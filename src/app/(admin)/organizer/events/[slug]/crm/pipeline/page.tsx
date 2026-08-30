/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { readSponsorshipRevenueCockpit } from "@/lib/crm/sponsorship-revenue-cockpit-read";
import { readSponsorshipWorkspace } from "@/lib/crm/sponsorship-workspace-read";
import CrmNav from "../crm-nav";
import SponsorshipModeNav from "./sponsorship-mode-nav";
import SponsorshipPortfolio from "./sponsorship-portfolio";
import SponsorshipRevenueCockpit from "./sponsorship-revenue-cockpit";

interface CrmPipelinePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    pageSize?: string | string[];
    portfolioCursor?: string | string[];
    candidateCursor?: string | string[];
    unqualifiedPageSize?: string | string[];
    unqualifiedCursor?: string | string[];
    mode?: string | string[];
  }>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function CrmPipelinePage({
  params,
  searchParams,
}: CrmPipelinePageProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const pageSizeRaw = first(query.pageSize);
  const workspaceInput = {
    pageSize: pageSizeRaw == null ? undefined : Number(pageSizeRaw),
    portfolioCursor: first(query.portfolioCursor),
    candidateCursor: first(query.candidateCursor),
    unqualifiedPageSize:
      first(query.unqualifiedPageSize) == null
        ? undefined
        : Number(first(query.unqualifiedPageSize)),
    unqualifiedCursor: first(query.unqualifiedCursor),
  };
  const mode = first(query.mode) === "revenue" ? "revenue" : "portfolio";
  const cockpit =
    mode === "revenue"
      ? await readSponsorshipRevenueCockpit(slug, workspaceInput)
      : null;
  const workspace =
    cockpit?.workspace ??
    (mode === "portfolio"
      ? await readSponsorshipWorkspace(slug, workspaceInput)
      : null);
  if (!workspace) notFound();

  return (
    <div className="min-h-screen bg-gray-900 p-4 text-white sm:p-6">
      <a
        href="#sponsorship-workspace-content"
        className="sr-only z-50 rounded bg-white px-3 py-2 text-gray-950 focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to sponsorship workspace
      </a>
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="break-words text-2xl font-bold sm:text-4xl">
            {workspace.event.name}
          </h1>
          <p className="text-gray-400">
            Event sponsorships with deal, work, and conversation context.
          </p>
        </header>
        <CrmNav slug={workspace.event.slug} active="pipeline" />
        <SponsorshipModeNav slug={workspace.event.slug} activeMode={mode} />
        <div
          id="sponsorship-workspace-content"
          tabIndex={-1}
          className="min-w-0 focus:outline-none"
        >
          {cockpit ? (
            <SponsorshipRevenueCockpit cockpit={cockpit} />
          ) : (
            <SponsorshipPortfolio workspace={workspace} />
          )}
        </div>
      </div>
    </div>
  );
}
