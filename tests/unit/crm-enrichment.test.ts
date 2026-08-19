/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1250 CRM contact enrichment: provider stub, enrich on create / re-enrich
 * idempotency, entered-vs-enriched side-by-side, sponsor lead scoping
 * (security denial), null-email empty state, case/whitespace-insensitive email match.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  crmContactFindUnique: vi.fn(),
  crmContactFindMany: vi.fn(),
  crmContactCreate: vi.fn(),
  crmContactUpsert: vi.fn(),
  crmContactUpdate: vi.fn(),
  crmContactEnrichmentUpdate: vi.fn(),
  crmContactEnrichmentUpsert: vi.fn(),
  leadFindFirst: vi.fn(),
  leadFindUnique: vi.fn(),
  leadFindMany: vi.fn(),
  leadCount: vi.fn(),
  organizationFindFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    crmContact: {
      findUnique: mocks.crmContactFindUnique,
      findMany: mocks.crmContactFindMany,
      create: mocks.crmContactCreate,
      upsert: mocks.crmContactUpsert,
      update: mocks.crmContactUpdate,
    },
    crmContactEnrichment: {
      update: mocks.crmContactEnrichmentUpdate,
      upsert: mocks.crmContactEnrichmentUpsert,
    },
    lead: {
      findFirst: mocks.leadFindFirst,
      findUnique: mocks.leadFindUnique,
      findMany: mocks.leadFindMany,
      count: mocks.leadCount,
    },
    organization: {
      findFirst: mocks.organizationFindFirst,
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import {
  FixtureEnrichmentProvider,
  NoopEnrichmentProvider,
  getEnrichmentProvider,
  resetEnrichmentProvider,
  setEnrichmentProvider,
  type EnrichmentProvider,
} from "@/lib/crm/enrichment-provider";
import {
  buildSideBySideFields,
  enrichCrmContact,
  ENRICHMENT_SAFE_TIMEOUT_MS,
  getContactEnrichmentView,
  getLeadEnrichmentForSponsor,
  getLeadsEnrichmentForSponsor,
} from "@/lib/crm/enrichment";
import { ensureCrmContact } from "@/lib/crm/contact-spine";
import {
  listLeadsForEventSponsor,
  SPONSOR_LEADS_DEFAULT_PAGE_SIZE,
  SPONSOR_LEADS_MAX_PAGE_SIZE,
} from "@/lib/booth-lead-capture";
import { normalizeCrmEmail } from "@/lib/crm/local-core";

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.CRM_ENRICHMENT_FIXTURE;
  resetEnrichmentProvider();
  // Most cases below exercise the enrichment path itself, so opt in to the
  // fixture explicitly. The default-off behaviour is pinned separately in
  // "enrichment provider default" and must not be re-enabled globally.
  setEnrichmentProvider(new FixtureEnrichmentProvider());
});

describe("enrichment provider default", () => {
  it("defaults to the no-op provider, NOT the fixture", () => {
    resetEnrichmentProvider();
    const provider = getEnrichmentProvider();
    expect(provider).toBeInstanceOf(NoopEnrichmentProvider);
    expect(provider.name).toBe("none");
  });

  it("writes nothing and never reads the contact when enrichment is off", async () => {
    resetEnrichmentProvider();

    const result = await enrichCrmContact("contact_1");

    expect(result.ok).toBe(false);
    // The fabricated-data blocker: no row may be created or updated, and we
    // should not even look the contact up.
    expect(mocks.crmContactEnrichmentUpsert).not.toHaveBeenCalled();
    expect(mocks.crmContactEnrichmentUpdate).not.toHaveBeenCalled();
    expect(mocks.crmContactFindUnique).not.toHaveBeenCalled();
  });

  it("uses the fixture only when CRM_ENRICHMENT_FIXTURE is explicitly set", () => {
    process.env.CRM_ENRICHMENT_FIXTURE = "1";
    resetEnrichmentProvider();
    expect(getEnrichmentProvider()).toBeInstanceOf(FixtureEnrichmentProvider);

    process.env.CRM_ENRICHMENT_FIXTURE = "0";
    resetEnrichmentProvider();
    expect(getEnrichmentProvider()).toBeInstanceOf(NoopEnrichmentProvider);
  });
});

describe("FixtureEnrichmentProvider", () => {
  it("produces clearly-marked fixture values when explicitly enabled", async () => {
    const provider = getEnrichmentProvider();
    expect(provider.name).toBe("fixture");
    expect(provider).toBeInstanceOf(FixtureEnrichmentProvider);

    const result = await provider.enrich({
      id: "c1",
      email: "bob@acme.com",
      companyName: "Acme",
      jobTitle: "Engineer",
    });
    expect(result?.provider).toBe("fixture");
    expect(result?.companyName).toBe("Acme (enriched)");
    expect(result?.jobTitle).toBe("Engineer (enriched)");
    expect(result?.linkedInUrl).toContain("bob");
    expect(result?.raw).toMatchObject({ fixture: true });
  });
});

describe("buildSideBySideFields (pure)", () => {
  it("keeps entered and enriched values side by side without merging", () => {
    const rows = buildSideBySideFields(
      { companyName: "Acme Inc", jobTitle: "Engineer" },
      {
        companyName: "Acme Incorporated",
        jobTitle: "Senior Engineer",
        linkedInUrl: "https://linkedin.com/in/bob",
        companySize: "51-200",
        industry: "Technology",
        provider: "fixture",
        fetchedAt: new Date("2026-08-09T12:00:00.000Z"),
        confidence: 0.5,
      },
    );

    const company = rows.find((r) => r.field === "companyName");
    expect(company).toEqual({
      field: "companyName",
      label: "Company",
      entered: "Acme Inc",
      enriched: "Acme Incorporated",
    });
    // Entered value is unmodified and distinct from enriched.
    expect(company?.entered).toBe("Acme Inc");
    expect(company?.entered).not.toBe(company?.enriched);

    const title = rows.find((r) => r.field === "jobTitle");
    expect(title?.entered).toBe("Engineer");
    expect(title?.enriched).toBe("Senior Engineer");
  });
});

describe("normalizeCrmEmail (matching contract)", () => {
  it("is case- and whitespace-insensitive for lead→contact resolution", () => {
    expect(normalizeCrmEmail(" Bob@Acme.com ")).toBe("bob@acme.com");
    expect(normalizeCrmEmail("BOB@ACME.COM")).toBe("bob@acme.com");
    expect(normalizeCrmEmail("  ")).toBeNull();
    expect(normalizeCrmEmail(null)).toBeNull();
    expect(normalizeCrmEmail(undefined)).toBeNull();
  });
});

describe("enrichCrmContact", () => {
  it("creates enrichment on first run and replaces (never duplicates) on re-enrich", async () => {
    const contact = {
      id: "contact_1",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
      companyName: "Acme",
      jobTitle: "Engineer",
      enrichment: null as { id: string } | null,
    };

    mocks.crmContactFindUnique.mockResolvedValueOnce({
      ...contact,
      enrichment: null,
    });
    mocks.crmContactEnrichmentUpsert.mockResolvedValueOnce({
      id: "enr_1",
      provider: "fixture",
    });

    const first = await enrichCrmContact("contact_1");
    expect(first).toEqual({
      ok: true,
      contactId: "contact_1",
      enrichmentId: "enr_1",
      created: true,
      provider: "fixture",
    });
    expect(mocks.crmContactEnrichmentUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.crmContactEnrichmentUpdate).not.toHaveBeenCalled();

    // Re-enrich: existing 1:1 row is updated, not duplicated.
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      ...contact,
      enrichment: { id: "enr_1" },
    });
    mocks.crmContactEnrichmentUpdate.mockResolvedValueOnce({
      id: "enr_1",
      provider: "fixture",
    });

    const second = await enrichCrmContact("contact_1");
    expect(second).toEqual({
      ok: true,
      contactId: "contact_1",
      enrichmentId: "enr_1",
      created: false,
      provider: "fixture",
    });
    expect(mocks.crmContactEnrichmentUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.crmContactEnrichmentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "enr_1" },
        data: expect.objectContaining({
          companyName: "Acme (enriched)",
          jobTitle: "Engineer (enriched)",
          provider: "fixture",
        }),
      }),
    );
    // Still only one upsert from the first call — re-enrich does not create a second row.
    expect(mocks.crmContactEnrichmentUpsert).toHaveBeenCalledTimes(1);
  });

  it("returns not found when contact is missing", async () => {
    mocks.crmContactFindUnique.mockResolvedValueOnce(null);
    const result = await enrichCrmContact("missing");
    expect(result).toEqual({ ok: false, error: "Contact not found" });
    expect(mocks.crmContactEnrichmentUpsert).not.toHaveBeenCalled();
  });

  it("propagates provider failures without writing", async () => {
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      id: "c1",
      email: "a@b.com",
      firstName: null,
      lastName: null,
      companyName: null,
      jobTitle: null,
      enrichment: null,
    });
    const failing: EnrichmentProvider = {
      name: "failing",
      enrich: async () => {
        throw new Error("provider down");
      },
    };
    setEnrichmentProvider(failing);
    const result = await enrichCrmContact("c1");
    expect(result).toEqual({ ok: false, error: "provider down" });
    expect(mocks.crmContactEnrichmentUpsert).not.toHaveBeenCalled();
  });
});

describe("ensureCrmContact fires enrichment on creation", () => {
  it("calls enrich after a new contact is created", async () => {
    mocks.crmContactFindUnique
      // ensureCrmContact: no existing contact
      .mockResolvedValueOnce(null)
      // enrichCrmContact: load created contact
      .mockResolvedValueOnce({
        id: "new_contact",
        email: "new@acme.com",
        firstName: "New",
        lastName: "Person",
        companyName: "Acme",
        jobTitle: null,
        enrichment: null,
      });
    mocks.crmContactUpsert.mockResolvedValueOnce({
      id: "new_contact",
      firstName: "New",
      lastName: "Person",
      companyName: "Acme",
    });
    mocks.crmContactEnrichmentUpsert.mockResolvedValueOnce({
      id: "enr_new",
      provider: "fixture",
    });

    const result = await ensureCrmContact({
      organizationId: "org_1",
      email: "new@acme.com",
      firstName: "New",
      lastName: "Person",
      companyName: "Acme",
      source: "manual",
    });

    expect(result).toEqual({ status: "created", contactId: "new_contact" });
    expect(mocks.crmContactUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.crmContactEnrichmentUpsert).toHaveBeenCalledTimes(1);
  });

  it("does not re-enrich when contact already exists", async () => {
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      id: "existing",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
      phone: null,
      companyName: "Acme",
      jobTitle: null,
      tags: [],
      roleHints: [],
      isProspect: false,
    });

    mocks.crmContactUpsert.mockResolvedValueOnce({
      id: "existing",
      firstName: "Bob",
      lastName: "Builder",
      companyName: "Acme",
    });

    const result = await ensureCrmContact({
      organizationId: "org_1",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
    });

    expect(result.status).toBe("existing");
    expect(mocks.crmContactUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.crmContactCreate).not.toHaveBeenCalled();
    expect(mocks.crmContactEnrichmentUpsert).not.toHaveBeenCalled();
  });
});

describe("getContactEnrichmentView (organizer)", () => {
  it("returns entered and enriched values where they differ; entered is unmodified", async () => {
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      id: "contact_1",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
      companyName: "Acme Inc",
      jobTitle: "Engineer",
      phone: null,
      enrichment: {
        companyName: "Acme Incorporated",
        jobTitle: "Senior Engineer",
        linkedInUrl: "https://linkedin.com/in/bob",
        companySize: "51-200",
        industry: "Technology",
        provider: "fixture",
        fetchedAt: new Date("2026-08-09T12:00:00.000Z"),
        confidence: 0.5,
      },
    });

    const view = await getContactEnrichmentView("contact_1");
    expect(view).not.toBeNull();
    expect(view!.entered.companyName).toBe("Acme Inc");
    expect(view!.enrichment?.companyName).toBe("Acme Incorporated");

    const company = view!.sideBySide.find((r) => r.field === "companyName");
    expect(company?.entered).toBe("Acme Inc");
    expect(company?.enriched).toBe("Acme Incorporated");
    // Critical: entered row is never merged/overwritten by enrichment.
    expect(view!.entered.companyName).not.toBe(view!.enrichment?.companyName);
  });

  it("never writes enrichment values back into the CrmContact row", async () => {
    // The read-side test above compares two mocked values, so it would still
    // pass if the write path clobbered CrmContact. This pins the write path:
    // run a real enrich and assert the source-of-truth row is never updated.
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      id: "contact_1",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
      companyName: "Acme Inc",
      jobTitle: "Engineer",
      enrichment: null,
    });
    mocks.crmContactEnrichmentUpsert.mockResolvedValueOnce({
      id: "enr_1",
      provider: "fixture",
    });

    const result = await enrichCrmContact("contact_1");

    expect(result.ok).toBe(true);
    expect(mocks.crmContactEnrichmentUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.crmContactUpdate).not.toHaveBeenCalled();
    expect(mocks.crmContactCreate).not.toHaveBeenCalled();
  });
});

describe("getLeadEnrichmentForSponsor (sponsor security + empty states)", () => {
  const LEAD_OWNED = {
    id: "lead_1",
    eventSponsorId: "sponsor_A",
    source: "BOOTH_SCAN" as const,
    capturedAt: new Date("2026-08-09T10:00:00.000Z"),
    firstName: "Bob",
    lastName: "Builder",
    email: "bob@acme.com",
    companyName: "Acme",
    jobTitle: "Engineer",
    capturedByTokenId: "tok_1",
    idempotencyKey: "key-1",
    eventSponsor: { eventId: "event_1" },
  };

  it("denies a sponsor requesting a lead belonging to a different eventSponsorId", async () => {
    // Scoped lookup returns null (wrong sponsor).
    mocks.leadFindFirst.mockResolvedValueOnce(null);
    // Existence check reveals the lead belongs to sponsor_A, not sponsor_B.
    mocks.leadFindUnique.mockResolvedValueOnce({
      id: "lead_1",
      eventSponsorId: "sponsor_A",
    });

    const result = await getLeadEnrichmentForSponsor({
      leadId: "lead_1",
      eventSponsorId: "sponsor_B",
    });

    expect(result).toEqual({
      ok: false,
      error: "forbidden",
      message: "Lead does not belong to this sponsor.",
    });
    expect(mocks.leadFindFirst).toHaveBeenCalledWith({
      where: { id: "lead_1", eventSponsorId: "sponsor_B" },
      include: { eventSponsor: { select: { eventId: true } } },
    });
    // Must not look up contacts after a forbidden lead.
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
    expect(mocks.crmContactFindUnique).not.toHaveBeenCalled();
  });

  it("returns not_found when the lead does not exist at all", async () => {
    mocks.leadFindFirst.mockResolvedValueOnce(null);
    mocks.leadFindUnique.mockResolvedValueOnce(null);

    const result = await getLeadEnrichmentForSponsor({
      leadId: "missing",
      eventSponsorId: "sponsor_A",
    });
    expect(result).toEqual({
      ok: false,
      error: "not_found",
      message: "Lead not found.",
    });
  });

  it("returns empty state (not error) for a lead with null/blank email", async () => {
    mocks.leadFindFirst.mockResolvedValueOnce({
      ...LEAD_OWNED,
      email: null,
    });

    const result = await getLeadEnrichmentForSponsor({
      leadId: "lead_1",
      eventSponsorId: "sponsor_A",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe("empty_no_email");
    expect(result.entered).toBeNull();
    expect(result.enrichment).toBeNull();
    // Never falls back to name/company matching.
    expect(mocks.crmContactFindUnique).not.toHaveBeenCalled();
  });

  it("returns empty state for blank whitespace-only email", async () => {
    mocks.leadFindFirst.mockResolvedValueOnce({
      ...LEAD_OWNED,
      email: "   ",
    });

    const result = await getLeadEnrichmentForSponsor({
      leadId: "lead_1",
      eventSponsorId: "sponsor_A",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe("empty_no_email");
    expect(mocks.crmContactFindUnique).not.toHaveBeenCalled();
  });

  it("matches contact email case- and whitespace-insensitively", async () => {
    mocks.leadFindFirst.mockResolvedValueOnce({
      ...LEAD_OWNED,
      email: " Bob@Acme.com ",
    });
    mocks.organizationFindFirst.mockResolvedValueOnce({ id: "org_1" });
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      id: "contact_1",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
      companyName: "Acme Inc",
      jobTitle: "Engineer",
      phone: null,
      enrichment: {
        companyName: "Acme Incorporated",
        jobTitle: "Engineer (enriched)",
        linkedInUrl: null,
        companySize: null,
        industry: null,
        provider: "fixture",
        fetchedAt: new Date("2026-08-09T12:00:00.000Z"),
        confidence: 0.5,
      },
    });

    const result = await getLeadEnrichmentForSponsor({
      leadId: "lead_1",
      eventSponsorId: "sponsor_A",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe("enriched");
    expect(mocks.crmContactFindUnique).toHaveBeenCalledWith({
      where: {
        organizationId_email: {
          organizationId: "org_1",
          email: "bob@acme.com",
        },
      },
      select: expect.any(Object),
    });
    expect(result.entered?.email).toBe("bob@acme.com");
    expect(result.entered?.companyName).toBe("Acme Inc");
    expect(result.enrichment?.companyName).toBe("Acme Incorporated");
  });

  it("happy path: authorized sponsor sees enrichment for their own lead", async () => {
    mocks.leadFindFirst.mockResolvedValueOnce(LEAD_OWNED);
    mocks.organizationFindFirst.mockResolvedValueOnce({ id: "org_1" });
    mocks.crmContactFindUnique.mockResolvedValueOnce({
      id: "contact_1",
      email: "bob@acme.com",
      firstName: "Bob",
      lastName: "Builder",
      companyName: "Acme Inc",
      jobTitle: "Engineer",
      phone: null,
      enrichment: {
        companyName: "Acme Incorporated",
        jobTitle: "Senior Engineer",
        linkedInUrl: "https://linkedin.com/in/bob",
        companySize: "51-200",
        industry: "Technology",
        provider: "fixture",
        fetchedAt: new Date("2026-08-09T12:00:00.000Z"),
        confidence: 0.5,
      },
    });

    const result = await getLeadEnrichmentForSponsor({
      leadId: "lead_1",
      eventSponsorId: "sponsor_A",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe("enriched");
    expect(result.lead.eventSponsorId).toBe("sponsor_A");
    const company = result.sideBySide.find((r) => r.field === "companyName");
    expect(company?.entered).toBe("Acme Inc");
    expect(company?.enriched).toBe("Acme Incorporated");
  });
});

describe("listLeadsForEventSponsor (pagination)", () => {
  function makeLead(i: number, eventSponsorId = "sponsor_A") {
    return {
      id: `lead_${i}`,
      eventSponsorId,
      source: "BOOTH_SCAN" as const,
      capturedAt: new Date(`2026-08-09T${String(10 + (i % 10)).padStart(2, "0")}:00:00.000Z`),
      firstName: `First${i}`,
      lastName: `Last${i}`,
      email: `user${i}@acme.com`,
      companyName: "Acme",
      jobTitle: "Engineer",
      capturedByTokenId: "tok_1",
      idempotencyKey: `key-${i}`,
      eventSponsor: { eventId: "event_1" },
    };
  }

  it("returns the requested page and a correct total", async () => {
    const pageRows = [makeLead(0), makeLead(1)];
    mocks.leadFindMany.mockResolvedValueOnce(pageRows);
    mocks.leadCount.mockResolvedValueOnce(75);

    const result = await listLeadsForEventSponsor("sponsor_A", {
      take: 2,
      skip: 4,
    });

    expect(result.total).toBe(75);
    expect(result.take).toBe(2);
    expect(result.skip).toBe(4);
    expect(result.leads).toHaveLength(2);
    expect(result.leads[0]?.id).toBe("lead_0");
    expect(mocks.leadFindMany).toHaveBeenCalledWith({
      where: { eventSponsorId: "sponsor_A" },
      orderBy: { capturedAt: "desc" },
      take: 2,
      skip: 4,
      include: { eventSponsor: { select: { eventId: true } } },
    });
    expect(mocks.leadCount).toHaveBeenCalledWith({
      where: { eventSponsorId: "sponsor_A" },
    });
  });

  it("defaults take to SPONSOR_LEADS_DEFAULT_PAGE_SIZE and clamps max", async () => {
    mocks.leadFindMany.mockResolvedValueOnce([]);
    mocks.leadCount.mockResolvedValueOnce(0);

    const defaults = await listLeadsForEventSponsor("sponsor_A");
    expect(defaults.take).toBe(SPONSOR_LEADS_DEFAULT_PAGE_SIZE);
    expect(defaults.skip).toBe(0);
    expect(mocks.leadFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: SPONSOR_LEADS_DEFAULT_PAGE_SIZE,
        skip: 0,
      }),
    );

    mocks.leadFindMany.mockResolvedValueOnce([]);
    mocks.leadCount.mockResolvedValueOnce(0);
    const clamped = await listLeadsForEventSponsor("sponsor_A", {
      take: 10_000,
      skip: -5,
    });
    expect(clamped.take).toBe(SPONSOR_LEADS_MAX_PAGE_SIZE);
    expect(clamped.skip).toBe(0);
  });
});

describe("getLeadsEnrichmentForSponsor (batched, bounded queries)", () => {
  function ownedLead(
    i: number,
    overrides: Partial<{
      id: string;
      eventSponsorId: string;
      email: string | null;
    }> = {},
  ) {
    return {
      id: overrides.id ?? `lead_${i}`,
      eventSponsorId: overrides.eventSponsorId ?? "sponsor_A",
      source: "BOOTH_SCAN" as const,
      capturedAt: new Date("2026-08-09T10:00:00.000Z"),
      firstName: `First${i}`,
      lastName: `Last${i}`,
      email: overrides.email === undefined ? `user${i}@acme.com` : overrides.email,
      companyName: "Acme",
      jobTitle: "Engineer",
    };
  }

  it("issues a bounded number of queries that does not scale with lead count", async () => {
    const LEAD_COUNT = 40;
    const leads = Array.from({ length: LEAD_COUNT }, (_, i) => ownedLead(i));
    mocks.organizationFindFirst.mockResolvedValueOnce({ id: "org_1" });
    mocks.crmContactFindMany.mockResolvedValueOnce(
      leads.map((lead, i) => ({
        id: `contact_${i}`,
        email: lead.email!,
        firstName: lead.firstName,
        lastName: lead.lastName,
        companyName: "Acme Inc",
        jobTitle: "Engineer",
        phone: null,
        enrichment: {
          companyName: "Acme Incorporated",
          jobTitle: "Senior Engineer",
          linkedInUrl: null,
          companySize: "51-200",
          industry: "Technology",
          provider: "fixture",
          fetchedAt: new Date("2026-08-09T12:00:00.000Z"),
          confidence: 0.5,
        },
      })),
    );

    const batch = await getLeadsEnrichmentForSponsor({
      eventSponsorId: "sponsor_A",
      leads,
    });

    expect(batch).toHaveLength(LEAD_COUNT);
    expect(batch.every((row) => row.status === "enriched")).toBe(true);

    // Bounded: one org resolve + one contact findMany. Must not scale with N.
    expect(mocks.organizationFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.crmContactFindMany).toHaveBeenCalledTimes(1);
    // Batch path must not re-query each lead (the N+1 the page used to do).
    expect(mocks.leadFindFirst).not.toHaveBeenCalled();
    expect(mocks.leadFindUnique).not.toHaveBeenCalled();
    expect(mocks.crmContactFindUnique).not.toHaveBeenCalled();

    const findManyArg = mocks.crmContactFindMany.mock.calls[0]?.[0];
    expect(findManyArg.where.organizationId).toBe("org_1");
    expect(findManyArg.where.email.in).toHaveLength(LEAD_COUNT);
  });

  it("security: a lead belonging to a different eventSponsorId is never included", async () => {
    const owned = ownedLead(1, {
      id: "lead_owned",
      eventSponsorId: "sponsor_A",
      email: "owned@acme.com",
    });
    const foreign = ownedLead(2, {
      id: "lead_foreign",
      eventSponsorId: "sponsor_B",
      email: "foreign-secret@other.com",
    });

    mocks.organizationFindFirst.mockResolvedValueOnce({ id: "org_1" });
    mocks.crmContactFindMany.mockResolvedValueOnce([
      {
        id: "contact_owned",
        email: "owned@acme.com",
        firstName: "Owned",
        lastName: "Lead",
        companyName: "Acme",
        jobTitle: "Engineer",
        phone: null,
        enrichment: null,
      },
    ]);

    const batch = await getLeadsEnrichmentForSponsor({
      eventSponsorId: "sponsor_A",
      // Deliberately mix a foreign lead into the input — batch must drop it.
      leads: [owned, foreign],
    });

    expect(batch).toHaveLength(1);
    expect(batch[0]?.lead.id).toBe("lead_owned");
    expect(batch[0]?.lead.eventSponsorId).toBe("sponsor_A");
    expect(batch.some((row) => row.lead.id === "lead_foreign")).toBe(false);
    expect(batch.some((row) => row.lead.email === "foreign-secret@other.com")).toBe(
      false,
    );

    // Critical: foreign email must not enter the contact IN-query.
    const emailsInQuery: string[] =
      mocks.crmContactFindMany.mock.calls[0]?.[0]?.where?.email?.in ?? [];
    expect(emailsInQuery).toEqual(["owned@acme.com"]);
    expect(emailsInQuery).not.toContain("foreign-secret@other.com");
  });

  it("handles empty emails and missing contacts without per-lead queries", async () => {
    const leads = [
      ownedLead(1, { email: null }),
      ownedLead(2, { email: "known@acme.com" }),
      ownedLead(3, { email: "missing@acme.com" }),
    ];
    mocks.organizationFindFirst.mockResolvedValueOnce({ id: "org_1" });
    mocks.crmContactFindMany.mockResolvedValueOnce([
      {
        id: "c_known",
        email: "known@acme.com",
        firstName: "Known",
        lastName: "Person",
        companyName: "Acme",
        jobTitle: null,
        phone: null,
        enrichment: {
          companyName: "Acme Co",
          jobTitle: null,
          linkedInUrl: null,
          companySize: null,
          industry: null,
          provider: "fixture",
          fetchedAt: new Date(),
          confidence: 0.5,
        },
      },
    ]);

    const batch = await getLeadsEnrichmentForSponsor({
      eventSponsorId: "sponsor_A",
      leads,
    });

    expect(batch.map((r) => r.status)).toEqual([
      "empty_no_email",
      "enriched",
      "empty_no_contact",
    ]);
    expect(mocks.crmContactFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.organizationFindFirst).toHaveBeenCalledTimes(1);
  });
});

describe("ensureCrmContact enrichment timeout", () => {
  it("returns successfully when the provider never settles; contact is still created", async () => {
    vi.useFakeTimers();
    try {
      // Never-settling provider — would hang the create path without a timeout.
      setEnrichmentProvider({
        name: "hanging",
        enrich: () => new Promise(() => {}),
      });

      mocks.crmContactFindUnique
        // ensureCrmContact: no existing contact
        .mockResolvedValueOnce(null)
        // enrichCrmContact: load the created contact before calling provider
        .mockResolvedValueOnce({
          id: "new_contact",
          email: "slow@acme.com",
          firstName: "Slow",
          lastName: "Person",
          companyName: "Acme",
          jobTitle: null,
          enrichment: null,
        });
      mocks.crmContactUpsert.mockResolvedValueOnce({
        id: "new_contact",
        firstName: "Slow",
        lastName: "Person",
        companyName: "Acme",
      });

      const pending = ensureCrmContact({
        organizationId: "org_1",
        email: "slow@acme.com",
        firstName: "Slow",
        lastName: "Person",
        companyName: "Acme",
        source: "manual",
      });

      // Advance past the safe timeout; creation must not remain hung.
      await vi.advanceTimersByTimeAsync(ENRICHMENT_SAFE_TIMEOUT_MS + 50);
      const result = await pending;

      expect(result).toEqual({ status: "created", contactId: "new_contact" });
      expect(mocks.crmContactUpsert).toHaveBeenCalledTimes(1);
      // Provider never resolved, so no enrichment row was written.
      expect(mocks.crmContactEnrichmentUpsert).not.toHaveBeenCalled();
      expect(mocks.crmContactEnrichmentUpdate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

