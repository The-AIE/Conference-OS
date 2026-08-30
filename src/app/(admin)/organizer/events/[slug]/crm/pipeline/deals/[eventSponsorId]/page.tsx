/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { readSponsorshipDealDetail } from "@/lib/crm/sponsorship-deal-detail-read";
import SponsorshipDealDetail from "../../../people/[kind]/[id]/sponsorship-deal-detail";

type SponsorshipDealDetailSearchParams = {
  casePageSize?: string | string[];
  caseCursor?: string | string[];
  selectedCaseId?: string | string[];
  messagePageSize?: string | string[];
  messageCursor?: string | string[];
};

interface SponsorshipDealDetailPageProps {
  params: Promise<{ slug: string; eventSponsorId: string }>;
  searchParams: Promise<SponsorshipDealDetailSearchParams>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function SponsorshipDealDetailPage({
  params,
  searchParams,
}: SponsorshipDealDetailPageProps) {
  const [{ slug, eventSponsorId }, query] = await Promise.all([
    params,
    searchParams,
  ]);
  const casePageSize = first(query.casePageSize);
  const messagePageSize = first(query.messagePageSize);
  const workspace = await readSponsorshipDealDetail(slug, eventSponsorId, {
    casePageSize: casePageSize == null ? undefined : Number(casePageSize),
    caseCursor: first(query.caseCursor),
    selectedCaseId: query.selectedCaseId,
    messagePageSize:
      messagePageSize == null ? undefined : Number(messagePageSize),
    messageCursor: first(query.messageCursor),
  });

  if (!workspace) notFound();
  return <SponsorshipDealDetail workspace={workspace} />;
}
