/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import { normalizeCrmEmail } from "@/lib/crm/local-core";
import { getEnrichmentProvider } from "@/lib/crm/enrichment-provider";
import {
  getLeadForEventSponsor,
  type LeadPublicFields,
} from "@/lib/booth-lead-capture";

const log = createLogger("crm-enrichment");

/** `NoopEnrichmentProvider.name` — enrichment is switched off. */
const ENRICHMENT_DISABLED_PROVIDER = "none";
export const ENRICHMENT_DISABLED_REASON = "Enrichment provider not configured";

/** The only public copy for enrichment failures; never derive it from provider input. */
export const ENRICHMENT_FAILURE_MESSAGE = "Enrichment failed. Please try again.";

type EnrichmentFailureOutcome =
  | "provider_rejection"
  | "timeout"
  | "malformed_response"
  | "thrown_exception";

/** Private classification signal: provider messages never determine an outcome. */
class EnrichmentFailure extends Error {
  constructor(readonly outcome: EnrichmentFailureOutcome) {
    super(outcome);
  }
}

/** Only deployment-known provider labels may enter logs. Never truncate arbitrary input. */
export function reportEnrichmentFailure(
  outcome: EnrichmentFailureOutcome,
  requestId: string = randomUUID(),
  providerName: unknown = "unknown",
): void {
  const provider = providerName === "fixture" || providerName === "none"
    ? providerName
    : "unknown";
  log.warn("enrichment_failed", { code: outcome, requestId, provider });
}

// The current interface has no rejection union. Explicit negative envelopes are
// rejected defensively; all other responses must match the partial-field contract.
const providerRejection = z.union([
  z.object({ ok: z.literal(false) }),
  z.object({ success: z.literal(false) }),
]);
const providerResponse = z.strictObject({
  companyName: z.string().nullable().optional(),
  jobTitle: z.string().nullable().optional(),
  linkedInUrl: z.string().nullable().optional(),
  companySize: z.string().nullable().optional(),
  industry: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  confidence: z.number().nullable().optional(),
  raw: z.record(z.string(), z.json()).nullable().optional(),
}).refine(value => Object.keys(value).length > 0);

/**
 * Resolve the deployment's single Organization.
 *
 * This is the site-org singleton (`src/lib/organization.ts` allows exactly one
 * row), which is why it is a bare `findFirst` here and in `contact-spine.ts`.
 * It is NOT derived from the lead's event: `Event` has no `organizationId`
 * column, so there is no event → organization edge to traverse today. If this
 * platform ever becomes genuinely multi-organization, that edge must be added
 * and every caller below rescoped to it, or contacts will resolve against the
 * wrong organization.
 */
async function resolveSiteOrganizationId(): Promise<string | null> {
  const org = await prisma.organization.findFirst({
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  return org?.id ?? null;
}

/** Enrichable professional fields shown side-by-side in the UI. */
const ENRICHMENT_DISPLAY_FIELDS = [
  "companyName",
  "jobTitle",
  "linkedInUrl",
  "companySize",
  "industry",
] as const;

export type EnrichmentDisplayField = (typeof ENRICHMENT_DISPLAY_FIELDS)[number];

export type EnteredContactFields = {
  email: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  jobTitle: string | null;
  phone: string | null;
};

export type EnrichedContactFields = {
  companyName: string | null;
  jobTitle: string | null;
  linkedInUrl: string | null;
  companySize: string | null;
  industry: string | null;
  provider: string | null;
  fetchedAt: Date | null;
  confidence: number | null;
};

export type SideBySideField = {
  field: EnrichmentDisplayField;
  label: string;
  entered: string | null;
  enriched: string | null;
};

const FIELD_LABELS: Record<EnrichmentDisplayField, string> = {
  companyName: "Company",
  jobTitle: "Job title",
  linkedInUrl: "LinkedIn",
  companySize: "Company size",
  industry: "Industry",
};

/**
 * Pure: pair entered vs enriched values per field. Never merges or prefers
 * one side — both are returned for display.
 */
export function buildSideBySideFields(
  entered: Pick<EnteredContactFields, "companyName" | "jobTitle">,
  enriched: EnrichedContactFields | null,
): SideBySideField[] {
  return ENRICHMENT_DISPLAY_FIELDS.map((field) => {
    let enteredValue: string | null = null;
    if (field === "companyName") enteredValue = entered.companyName ?? null;
    else if (field === "jobTitle") enteredValue = entered.jobTitle ?? null;
    // linkedInUrl / companySize / industry are enrichment-only today.

    const enrichedValue = enriched ? (enriched[field] ?? null) : null;
    return {
      field,
      label: FIELD_LABELS[field],
      entered: enteredValue,
      enriched: enrichedValue,
    };
  });
}

export type EnrichCrmContactResult =
  | {
      ok: true;
      contactId: string;
      enrichmentId: string;
      created: boolean;
      provider: string | null;
    }
  | { ok: false; error: string };

/**
 * Fetch (or re-fetch) enrichment for a CrmContact via the active provider
 * and upsert the 1:1 CrmContactEnrichment row. Never mutates the entered
 * CrmContact columns. Idempotent: re-enrich replaces the single row.
 */
export async function enrichCrmContact(
  contactId: string,
  options?: { timeoutMs?: number },
): Promise<EnrichCrmContactResult> {
  const requestId = randomUUID();
  let providerName: unknown = "unknown";
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const provider = getEnrichmentProvider();
    providerName = provider.name;
    // Disabled enrichment must not read, write, start timers, or log a failure.
    if (providerName === ENRICHMENT_DISABLED_PROVIDER) {
      return { ok: false, error: ENRICHMENT_DISABLED_REASON };
    }

    async function attempt(): Promise<EnrichCrmContactResult> {
      const contact = await prisma.crmContact.findUnique({
        where: { id: contactId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          companyName: true,
          jobTitle: true,
          enrichment: { select: { id: true } },
        },
      });
      if (expired) throw new EnrichmentFailure("timeout");
      if (!contact) return { ok: false, error: "Contact not found" };

      const response: unknown = await provider.enrich({
        id: contact.id,
        email: contact.email,
        firstName: contact.firstName,
        lastName: contact.lastName,
        companyName: contact.companyName,
        jobTitle: contact.jobTitle,
      });
      // The race cannot cancel external I/O. Check before validation/persistence
      // so a late provider response cannot resume writes or emit another log.
      if (expired) throw new EnrichmentFailure("timeout");
      if (providerRejection.safeParse(response).success) {
        throw new EnrichmentFailure("provider_rejection");
      }
      const parsed = providerResponse.safeParse(response);
      if (!parsed.success) throw new EnrichmentFailure("malformed_response");
      const result = parsed.data;

      const now = new Date();
      const rawJson: Prisma.InputJsonValue | undefined = result.raw
        ? (result.raw as Prisma.InputJsonValue)
        : undefined;
      const data = {
        companyName: result.companyName ?? null,
        jobTitle: result.jobTitle ?? null,
        linkedInUrl: result.linkedInUrl ?? null,
        companySize: result.companySize ?? null,
        industry: result.industry ?? null,
        provider: result.provider ?? provider.name,
        fetchedAt: now,
        confidence:
          typeof result.confidence === "number" && Number.isFinite(result.confidence)
            ? result.confidence
            : null,
        raw: rawJson,
      };

      // The deadline bounds lookup/provider work, not persistence. Once a write
      // starts, await its result so a saved enrichment still triggers refresh.
      if (timer !== undefined) clearTimeout(timer);
      const existingId = contact.enrichment?.id;
      if (existingId) {
        const updated = await prisma.crmContactEnrichment.update({
          where: { id: existingId },
          data,
          select: { id: true, provider: true },
        });
        return {
          ok: true,
          contactId,
          enrichmentId: updated.id,
          created: false,
          provider: updated.provider,
        };
      }

      // Prefer upsert on contactId unique for race safety if two creates race.
      const upserted = await prisma.crmContactEnrichment.upsert({
        where: { contactId },
        create: {
          contactId,
          ...data,
        },
        update: data,
        select: { id: true, provider: true },
      });

      return {
        ok: true,
        contactId,
        enrichmentId: upserted.id,
        created: !existingId,
        provider: upserted.provider,
      };
    }

    return await Promise.race([
      attempt(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new EnrichmentFailure("timeout"));
        }, options?.timeoutMs ?? ENRICHMENT_SAFE_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    reportEnrichmentFailure(
      error instanceof EnrichmentFailure ? error.outcome : "thrown_exception",
      requestId,
      providerName,
    );
    return { ok: false, error: ENRICHMENT_FAILURE_MESSAGE };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Bound enrichment waits so a hung provider cannot stall contact creation. */
export const ENRICHMENT_SAFE_TIMEOUT_MS = 3_000;

/**
 * Contact creation ignores the sanitized result. The core owns the timeout and
 * the one failure log per attempt; this wrapper must not re-log returned text.
 */
export async function enrichCrmContactSafe(
  contactId: string,
  options?: { timeoutMs?: number },
): Promise<void> {
  await enrichCrmContact(contactId, options);
}

export type ContactWithEnrichmentView = {
  contactId: string;
  entered: EnteredContactFields;
  enrichment: EnrichedContactFields | null;
  sideBySide: SideBySideField[];
};

/**
 * Organizer view: load entered CrmContact + enrichment side by side.
 * Returns null when the contact does not exist.
 */
export async function getContactEnrichmentView(
  contactId: string,
): Promise<ContactWithEnrichmentView | null> {
  const contact = await prisma.crmContact.findUnique({
    where: { id: contactId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      companyName: true,
      jobTitle: true,
      phone: true,
      enrichment: {
        select: {
          companyName: true,
          jobTitle: true,
          linkedInUrl: true,
          companySize: true,
          industry: true,
          provider: true,
          fetchedAt: true,
          confidence: true,
        },
      },
    },
  });
  if (!contact) return null;

  const entered: EnteredContactFields = {
    email: contact.email,
    firstName: contact.firstName,
    lastName: contact.lastName,
    companyName: contact.companyName,
    jobTitle: contact.jobTitle,
    phone: contact.phone,
  };

  const enrichment: EnrichedContactFields | null = contact.enrichment
    ? {
        companyName: contact.enrichment.companyName,
        jobTitle: contact.enrichment.jobTitle,
        linkedInUrl: contact.enrichment.linkedInUrl,
        companySize: contact.enrichment.companySize,
        industry: contact.enrichment.industry,
        provider: contact.enrichment.provider,
        fetchedAt: contact.enrichment.fetchedAt,
        confidence: contact.enrichment.confidence,
      }
    : null;

  return {
    contactId: contact.id,
    entered,
    enrichment,
    sideBySide: buildSideBySideFields(entered, enrichment),
  };
}

/**
 * Resolve a CrmContact for an event subject by email (org-scoped). Used by
 * the organizer people detail page when the subject is not itself a CrmContact.
 */
export async function resolveContactIdForSubjectEmail(
  email: string | null | undefined,
): Promise<string | null> {
  const organizationId = await resolveSiteOrganizationId();
  const normalized = normalizeCrmEmail(email);
  if (!organizationId || !normalized) return null;

  const contact = await prisma.crmContact.findUnique({
    where: {
      organizationId_email: { organizationId, email: normalized },
    },
    select: { id: true },
  });
  return contact?.id ?? null;
}

export type SponsorLeadEnrichmentResult =
  | {
      ok: true;
      status: "enriched" | "empty_no_email" | "empty_no_contact" | "empty_no_enrichment";
      lead: LeadPublicFields;
      entered: EnteredContactFields | null;
      enrichment: EnrichedContactFields | null;
      sideBySide: SideBySideField[];
    }
  | { ok: false; error: "forbidden" | "not_found"; message: string };

/**
 * Authorize the lead against the caller's EventSponsor through getLeadForEventSponsor, rejecting
 * foreign leads rather than returning an empty result. Match normalized email within the
 * organization; a blank email has no name or company fallback.
 */
export async function getLeadEnrichmentForSponsor(input: {
  leadId: string;
  /** Caller's authorized EventSponsor id — never taken as untrusted alone. */
  eventSponsorId: string;
}): Promise<SponsorLeadEnrichmentResult> {
  const lead = await getLeadForEventSponsor({
    leadId: input.leadId,
    eventSponsorId: input.eventSponsorId,
  });

  if (!lead) {
    // Distinguishes "lead exists but wrong sponsor" from "no such lead" so
    // callers can return 403 vs 404 without leaking existence across sponsors.
    const anyLead = await prisma.lead.findUnique({
      where: { id: input.leadId },
      select: { id: true, eventSponsorId: true },
    });
    if (anyLead && anyLead.eventSponsorId !== input.eventSponsorId) {
      return {
        ok: false,
        error: "forbidden",
        message: "Lead does not belong to this sponsor.",
      };
    }
    return {
      ok: false,
      error: "not_found",
      message: "Lead not found.",
    };
  }

  // getLeadForEventSponsor already opened under the sponsor-bound AAD.
  const opened = lead;
  const leadPublic: LeadPublicFields = {
    id: opened.id,
    eventSponsorId: opened.eventSponsorId,
    source: opened.source,
    capturedAt: opened.capturedAt,
    firstName: opened.firstName ?? null,
    lastName: opened.lastName ?? null,
    email: opened.email ?? null,
    companyName: opened.companyName ?? null,
    jobTitle: opened.jobTitle ?? null,
  };

  const normalizedEmail = normalizeCrmEmail(opened.email);
  if (!normalizedEmail) {
    return {
      ok: true,
      status: "empty_no_email",
      lead: leadPublic,
      entered: null,
      enrichment: null,
      sideBySide: buildSideBySideFields(
        { companyName: opened.companyName, jobTitle: opened.jobTitle },
        null,
      ),
    };
  }

  // organizationId is the site-org singleton, never request input. It is NOT
  // derived from the lead's event — see resolveSiteOrganizationId for why, and
  // for what has to change before this platform can host multiple orgs.
  const organizationId = await resolveSiteOrganizationId();
  if (!organizationId) {
    return {
      ok: true,
      status: "empty_no_contact",
      lead: leadPublic,
      entered: null,
      enrichment: null,
      sideBySide: buildSideBySideFields(
        { companyName: opened.companyName, jobTitle: opened.jobTitle },
        null,
      ),
    };
  }

  const contact = await prisma.crmContact.findUnique({
    where: {
      organizationId_email: {
        organizationId,
        email: normalizedEmail,
      },
    },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      companyName: true,
      jobTitle: true,
      phone: true,
      enrichment: {
        select: {
          companyName: true,
          jobTitle: true,
          linkedInUrl: true,
          companySize: true,
          industry: true,
          provider: true,
          fetchedAt: true,
          confidence: true,
        },
      },
    },
  });

  if (!contact) {
    return {
      ok: true,
      status: "empty_no_contact",
      lead: leadPublic,
      entered: null,
      enrichment: null,
      sideBySide: buildSideBySideFields(
        { companyName: opened.companyName, jobTitle: opened.jobTitle },
        null,
      ),
    };
  }

  const entered: EnteredContactFields = {
    email: contact.email,
    firstName: contact.firstName,
    lastName: contact.lastName,
    companyName: contact.companyName,
    jobTitle: contact.jobTitle,
    phone: contact.phone,
  };

  const enrichment: EnrichedContactFields | null = contact.enrichment
    ? {
        companyName: contact.enrichment.companyName,
        jobTitle: contact.enrichment.jobTitle,
        linkedInUrl: contact.enrichment.linkedInUrl,
        companySize: contact.enrichment.companySize,
        industry: contact.enrichment.industry,
        provider: contact.enrichment.provider,
        fetchedAt: contact.enrichment.fetchedAt,
        confidence: contact.enrichment.confidence,
      }
    : null;

  return {
    ok: true,
    status: enrichment ? "enriched" : "empty_no_enrichment",
    lead: leadPublic,
    entered,
    enrichment,
    sideBySide: buildSideBySideFields(entered, enrichment),
  };
}

/** Shape returned by the batched sponsor enrichment loader (always ok rows). */
export type SponsorLeadEnrichmentBatchItem = {
  status:
    | "enriched"
    | "empty_no_email"
    | "empty_no_contact"
    | "empty_no_enrichment";
  lead: LeadPublicFields;
  entered: EnteredContactFields | null;
  enrichment: EnrichedContactFields | null;
  sideBySide: SideBySideField[];
};

const CONTACT_ENRICHMENT_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  companyName: true,
  jobTitle: true,
  phone: true,
  enrichment: {
    select: {
      companyName: true,
      jobTitle: true,
      linkedInUrl: true,
      companySize: true,
      industry: true,
      provider: true,
      fetchedAt: true,
      confidence: true,
    },
  },
} as const;

function mapContactToEnrichmentParts(contact: {
  email: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  jobTitle: string | null;
  phone: string | null;
  enrichment: {
    companyName: string | null;
    jobTitle: string | null;
    linkedInUrl: string | null;
    companySize: string | null;
    industry: string | null;
    provider: string | null;
    fetchedAt: Date;
    confidence: number | null;
  } | null;
}): {
  entered: EnteredContactFields;
  enrichment: EnrichedContactFields | null;
  status: "enriched" | "empty_no_enrichment";
  sideBySide: SideBySideField[];
} {
  const entered: EnteredContactFields = {
    email: contact.email,
    firstName: contact.firstName,
    lastName: contact.lastName,
    companyName: contact.companyName,
    jobTitle: contact.jobTitle,
    phone: contact.phone,
  };
  const enrichment: EnrichedContactFields | null = contact.enrichment
    ? {
        companyName: contact.enrichment.companyName,
        jobTitle: contact.enrichment.jobTitle,
        linkedInUrl: contact.enrichment.linkedInUrl,
        companySize: contact.enrichment.companySize,
        industry: contact.enrichment.industry,
        provider: contact.enrichment.provider,
        fetchedAt: contact.enrichment.fetchedAt,
        confidence: contact.enrichment.confidence,
      }
    : null;
  return {
    entered,
    enrichment,
    status: enrichment ? "enriched" : "empty_no_enrichment",
    sideBySide: buildSideBySideFields(entered, enrichment),
  };
}

/**
 * Drop foreign EventSponsor leads before collecting any email for batch enrichment. Use one
 * organization lookup and one contact query per page to keep query count constant, reserving
 * getLeadEnrichmentForSponsor for single-lead requests.
 */
export async function getLeadsEnrichmentForSponsor(input: {
  eventSponsorId: string;
  /** Must come from an eventSponsorId-scoped list (e.g. listLeadsForEventSponsor). */
  leads: LeadPublicFields[];
}): Promise<SponsorLeadEnrichmentBatchItem[]> {
  // Defense in depth: never trust a lead whose eventSponsorId does not match.
  // Foreign leads are dropped entirely — their emails must not enter the batch.
  // listLeadsForEventSponsor already opened contact fields. Do not
  // `.map(withOpenedLeadContactFields)` — a second argument would be
  // the array index, not a tenant id.
  const scoped = input.leads.filter(
    (lead) => lead.eventSponsorId === input.eventSponsorId,
  );

  if (scoped.length === 0) return [];

  const emails: string[] = [];
  const emailSet = new Set<string>();
  for (const lead of scoped) {
    const normalized = normalizeCrmEmail(lead.email);
    if (normalized && !emailSet.has(normalized)) {
      emailSet.add(normalized);
      emails.push(normalized);
    }
  }

  // organizationId is the site-org singleton, never request input.
  const organizationId =
    emails.length > 0 ? await resolveSiteOrganizationId() : null;

  const contactByEmail = new Map<
    string,
    {
      email: string;
      firstName: string | null;
      lastName: string | null;
      companyName: string | null;
      jobTitle: string | null;
      phone: string | null;
      enrichment: {
        companyName: string | null;
        jobTitle: string | null;
        linkedInUrl: string | null;
        companySize: string | null;
        industry: string | null;
        provider: string | null;
        fetchedAt: Date;
        confidence: number | null;
      } | null;
    }
  >();

  if (organizationId && emails.length > 0) {
    const contacts = await prisma.crmContact.findMany({
      where: {
        organizationId,
        email: { in: emails },
      },
      select: CONTACT_ENRICHMENT_SELECT,
    });
    for (const contact of contacts) {
      contactByEmail.set(contact.email, contact);
    }
  }

  return scoped.map((lead): SponsorLeadEnrichmentBatchItem => {
    const leadPublic: LeadPublicFields = {
      id: lead.id,
      eventSponsorId: lead.eventSponsorId,
      source: lead.source,
      capturedAt: lead.capturedAt,
      firstName: lead.firstName,
      lastName: lead.lastName,
      email: lead.email,
      companyName: lead.companyName,
      jobTitle: lead.jobTitle,
    };

    const normalizedEmail = normalizeCrmEmail(lead.email);
    if (!normalizedEmail) {
      return {
        status: "empty_no_email",
        lead: leadPublic,
        entered: null,
        enrichment: null,
        sideBySide: buildSideBySideFields(
          { companyName: lead.companyName, jobTitle: lead.jobTitle },
          null,
        ),
      };
    }

    const contact = contactByEmail.get(normalizedEmail);
    if (!contact) {
      return {
        status: "empty_no_contact",
        lead: leadPublic,
        entered: null,
        enrichment: null,
        sideBySide: buildSideBySideFields(
          { companyName: lead.companyName, jobTitle: lead.jobTitle },
          null,
        ),
      };
    }

    const parts = mapContactToEnrichmentParts(contact);
    return {
      status: parts.status,
      lead: leadPublic,
      entered: parts.entered,
      enrichment: parts.enrichment,
      sideBySide: parts.sideBySide,
    };
  });
}
