/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { prisma } from "@/lib/db";
import type { CrmSubjectKind } from "@prisma/client";
import {
  resolvePipelineStage,
  type CrmPipelineStageValue,
} from "@/lib/crm/local-core";
import {
  loadSponsorPipeline,
  resolveSponsorDealStageKey,
  type SponsorPipelineStageDto,
} from "@/lib/crm/sponsor-pipeline";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";

export interface CrmOrgRow {
  kind: "EVENT_SPONSOR";
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  tierName: string;
  stage: CrmPipelineStageValue;
  paid: boolean;
  invoiceSentDate: string | null;
  invoiceReference: string | null;
  /** Deal amount in cents for RevenueTarget forecasting. */
  amountCents: number | null;
  expectedCloseAt: string | null;
  tags: string[];
  openTaskCount: number;
  href: string;
}

export interface CrmPipelineDealRow extends Omit<CrmOrgRow, "stage"> {
  /** Dynamic CrmPipelineStageDef.key. */
  stage: string;
  /** False when a legacy fallback key has no configured board column. */
  stageConfigured: boolean;
}

export interface CrmPipelineBoardData {
  stages: SponsorPipelineStageDto[];
  deals: CrmPipelineDealRow[];
}

function orgHref(slug: string, id: string): string {
  return `/organizer/events/${slug}/crm/people/EVENT_SPONSOR/${id}`;
}

function dealHref(slug: string, id: string): string {
  return `/organizer/events/${slug}/crm/pipeline/deals/${id}`;
}

async function loadTagMap(
  eventId: string,
  subjectKind: CrmSubjectKind,
  subjectIds: string[],
): Promise<Map<string, string[]>> {
  if (subjectIds.length === 0) return new Map();
  const rows = await prisma.crmTagAssignment.findMany({
    where: {
      eventId,
      subjectKind,
      subjectId: { in: subjectIds },
    },
    select: {
      subjectId: true,
      tag: { select: { name: true } },
    },
  });
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.subjectId) ?? [];
    list.push(row.tag.name);
    map.set(row.subjectId, list);
  }
  return map;
}

async function loadOpenTaskCounts(
  eventId: string,
  subjectKind: CrmSubjectKind,
  subjectIds: string[],
): Promise<Map<string, number>> {
  if (subjectIds.length === 0) return new Map();
  const groups = await prisma.crmTask.groupBy({
    by: ["subjectId"],
    where: {
      eventId,
      subjectKind,
      subjectId: { in: subjectIds },
      completedAt: null,
    },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.subjectId, g._count._all]));
}

async function loadCrmOrgDealRows(eventId: string) {
  const deals = await prisma.eventSponsor.findMany({
    where: { eventId, sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } } },
    select: {
      id: true,
      paid: true,
      invoiceSentDate: true,
      invoiceReference: true,
      pipelineStage: true,
      pipelineStageId: true,
      pipelineStageDef: {
        select: { id: true, key: true, pipelineId: true },
      },
      pipelineAmountCents: true,
      expectedCloseAt: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
      tier: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  const ids = deals.map((d) => d.id);
  const [tags, tasks] = await Promise.all([
    loadTagMap(eventId, "EVENT_SPONSOR", ids),
    loadOpenTaskCounts(eventId, "EVENT_SPONSOR", ids),
  ]);

  return { deals, tags, tasks };
}

export async function listCrmOrgs(
  eventId: string,
  slug: string,
  opts?: { q?: string },
): Promise<CrmOrgRow[]> {
  const { deals, tags, tasks } = await loadCrmOrgDealRows(eventId);

  const q = opts?.q?.trim().toLowerCase() ?? "";
  return deals
    .map((d) => {
      const stage = resolvePipelineStage({
        paid: d.paid,
        pipelineStage: d.pipelineStage,
      });
      return {
        kind: "EVENT_SPONSOR" as const,
        id: d.id,
        name: d.sponsor.companyName,
        contactName: primaryFromSponsor(d.sponsor).name,
        contactEmail: primaryFromSponsor(d.sponsor).email,
        tierName: d.tier.name,
        stage,
        paid: d.paid,
        invoiceSentDate: d.invoiceSentDate?.toISOString().slice(0, 10) ?? null,
        invoiceReference: d.invoiceReference ?? null,
        amountCents: d.pipelineAmountCents,
        expectedCloseAt: d.expectedCloseAt?.toISOString() ?? null,
        tags: tags.get(d.id) ?? [],
        openTaskCount: tasks.get(d.id) ?? 0,
        href: orgHref(slug, d.id),
      };
    })
    .filter((row) => {
      if (!q) return true;
      const hay = [
        row.name,
        row.contactName ?? "",
        row.contactEmail ?? "",
        row.tierName,
        row.stage,
        ...row.tags,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
}

export async function listCrmPipelineDeals(
  eventId: string,
  slug: string,
): Promise<CrmPipelineBoardData> {
  const [pipeline, loaded] = await Promise.all([
    loadSponsorPipeline(),
    loadCrmOrgDealRows(eventId),
  ]);
  const configuredStageKeys = new Set(
    pipeline.stages.map((stage) => stage.key),
  );
  const deals = loaded.deals.map((deal): CrmPipelineDealRow => {
    const primary = primaryFromSponsor(deal.sponsor);
    const stage = resolveSponsorDealStageKey(deal, pipeline);
    return {
      kind: "EVENT_SPONSOR",
      id: deal.id,
      name: deal.sponsor.companyName,
      contactName: primary.name,
      contactEmail: primary.email,
      tierName: deal.tier.name,
      stage,
      stageConfigured: configuredStageKeys.has(stage),
      paid: deal.paid,
      invoiceSentDate: deal.invoiceSentDate?.toISOString().slice(0, 10) ?? null,
      invoiceReference: deal.invoiceReference ?? null,
      amountCents: deal.pipelineAmountCents,
      expectedCloseAt: deal.expectedCloseAt?.toISOString() ?? null,
      tags: loaded.tags.get(deal.id) ?? [],
      openTaskCount: loaded.tasks.get(deal.id) ?? 0,
      href: dealHref(slug, deal.id),
    };
  });

  return { stages: pipeline.stages, deals };
}
