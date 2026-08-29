/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { getSiteOrganizationId } from "@/lib/crm/contact-spine";
import {
  clampCrmPeoplePageSize,
  CRM_ROLE_LABELS,
  type CrmPersonKind,
  type CrmSubjectKindValue,
} from "@/lib/crm/local-core";
import {
  hydrateCrmPeopleCandidates,
  queryCrmPeopleCandidates,
  type CrmLegacyPeopleSource,
} from "@/lib/crm/people-query";

export interface CrmPersonRow {
  kind: CrmPersonKind;
  /** All kinds when the same email appears as multiple roles. */
  kinds: CrmPersonKind[];
  id: string;
  /** Org-scoped contact spine id when known (#876). */
  contactId: string | null;
  name: string;
  email: string | null;
  organization: string | null;
  roles: string[];
  tags: string[];
  openTaskCount: number;
  href: string;
  /** CSV / outreach prospect — not an attendee. */
  isProspect?: boolean;
}

export interface ListCrmPeopleResult {
  people: CrmPersonRow[];
  /** Opaque cursor for the next page (contact id or synthetic key). */
  nextCursor: string | null;
  pageSize: number;
  /**
   * Compatibility field retained while callers migrate from the old safety
   * ceiling. Database-backed keyset pagination no longer truncates sources.
   */
  truncated: boolean;
  /** Legacy sources represented on this page, visible until backfill completes. */
  legacyFallbackSources: CrmLegacyPeopleSource[];
}

export interface ListCrmPeopleOptions {
  q?: string;
  kind?: string | null;
  cursor?: string | null;
  limit?: number | null;
  /**
   * Include organization-wide outreach prospects that are not linked to this
   * event. Organizer and system-wide callers preserve the historical default;
   * event-scoped MCP callers disable it to enforce event-link membership.
   */
  includeOrganizationProspects?: boolean;
}

function subjectHref(
  slug: string,
  kind: CrmSubjectKindValue,
  id: string,
): string {
  return `/organizer/events/${slug}/crm/people/${kind}/${id}`;
}

/** Contact-first CRM list with bounded database-backed keyset pagination. */
export async function listCrmPeople(
  eventId: string,
  slug: string,
  opts?: ListCrmPeopleOptions,
): Promise<ListCrmPeopleResult> {
  const pageSize = clampCrmPeoplePageSize(opts?.limit);
  const organizationId = await getSiteOrganizationId();
  const candidatePage = await queryCrmPeopleCandidates({
    eventId,
    organizationId,
    q: opts?.q ?? "",
    kind: opts?.kind ?? null,
    cursor: opts?.cursor?.trim() || null,
    pageSize,
    includeOrganizationProspects: opts?.includeOrganizationProspects !== false,
  });
  const hydration = await hydrateCrmPeopleCandidates(
    eventId,
    candidatePage.candidates,
  );

  const people = candidatePage.candidates.map((candidate): CrmPersonRow => {
    const hydrated = hydration.get(candidate.sourceKey);
    if (!hydrated) {
      throw new Error(
        `Missing CRM people hydration for ${candidate.sourceKey}`,
      );
    }
    const roles = Array.from(new Set(hydrated.roles));
    const tags = Array.from(
      new Set([...hydrated.contactTags, ...hydrated.assignedTags]),
    );
    return {
      kind: hydrated.primaryKind,
      kinds: hydrated.kinds,
      id: hydrated.primaryId,
      contactId: candidate.contactId,
      name: candidate.name,
      email: candidate.email,
      organization: candidate.organization,
      roles: roles.length > 0 ? roles : [CRM_ROLE_LABELS[hydrated.primaryKind]],
      tags,
      openTaskCount: hydrated.openTaskCount,
      href: subjectHref(slug, hydrated.primaryKind, hydrated.primaryId),
      isProspect: candidate.isProspect || undefined,
    };
  });

  return {
    people,
    nextCursor: candidatePage.nextCursor,
    pageSize,
    truncated: false,
    legacyFallbackSources: candidatePage.legacyFallbackSources,
  };
}
