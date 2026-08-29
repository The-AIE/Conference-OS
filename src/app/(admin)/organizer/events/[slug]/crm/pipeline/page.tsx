/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { readSponsorshipWorkspace } from "@/lib/crm/sponsorship-workspace-read";
import CrmNav from "../crm-nav";
import SponsorshipPortfolio from "./sponsorship-portfolio";

interface CrmPipelinePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    pageSize?: string | string[];
    portfolioCursor?: string | string[];
    candidateCursor?: string | string[];
    unqualifiedPageSize?: string | string[];
    unqualifiedCursor?: string | string[];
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
  const workspace = await readSponsorshipWorkspace(slug, {
    pageSize: pageSizeRaw == null ? undefined : Number(pageSizeRaw),
    portfolioCursor: first(query.portfolioCursor),
    candidateCursor: first(query.candidateCursor),
    unqualifiedPageSize:
      first(query.unqualifiedPageSize) == null
        ? undefined
        : Number(first(query.unqualifiedPageSize)),
    unqualifiedCursor: first(query.unqualifiedCursor),
  });
  if (!workspace) notFound();

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{workspace.event.name}</h1>
          <p className="text-gray-400">
            Event sponsorships with deal, work, and conversation context.
          </p>
        </header>
        <CrmNav slug={workspace.event.slug} active="pipeline" />
        <SponsorshipPortfolio workspace={workspace} />
      </div>
    </div>
  );
}
