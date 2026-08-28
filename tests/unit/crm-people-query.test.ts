/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

import {
  CRM_PEOPLE_SOURCES,
  CRM_PEOPLE_SORT_NAME_MAX,
  buildCrmPeopleSourceQuery,
  decodeCrmPeopleCursor,
  encodeCrmPeopleCursor,
  hydrateCrmPeopleCandidates,
  queryCrmPeopleCandidates,
  type CrmPeopleCandidate,
  type CrmPeopleHydration,
  type CrmPeopleSource,
} from "@/lib/crm/people-query";

function compare(left: CrmPeopleCandidate, right: CrmPeopleCandidate) {
  return (
    Buffer.compare(Buffer.from(left.sortName), Buffer.from(right.sortName)) ||
    Buffer.compare(Buffer.from(left.sourceKey), Buffer.from(right.sourceKey))
  );
}

function makeCandidate(
  source: CrmPeopleSource,
  n: number,
  sortName = `attendee ${String(n).padStart(6, "0")}`,
): CrmPeopleCandidate {
  const kindBySource = {
    contact: null,
    registration: "REGISTRATION",
    speaker: "SPEAKER",
    sponsor: "SPONSOR_CONTACT",
    vendor: "VENDOR",
    volunteer: "VOLUNTEER",
  } as const;
  return {
    source,
    sourceKey: `${source}:${String(n).padStart(6, "0")}`,
    contactId: source === "contact" ? `contact-${n}` : null,
    subjectKind: kindBySource[source],
    subjectId: `${source}-${n}`,
    name: sortName,
    email: `${source}-${n}@example.com`,
    organization: null,
    isProspect: false,
    sortName: Array.from(sortName).slice(0, CRM_PEOPLE_SORT_NAME_MAX).join(""),
  };
}

function boundedLoader(data: Map<CrmPeopleSource, CrmPeopleCandidate[]>) {
  return vi.fn(async (source: CrmPeopleSource, input) => {
    const rows = [...(data.get(source) ?? [])].sort(compare);
    const after = input.after;
    return rows
      .filter((candidate) => {
        if (!after) return true;
        return (
          Buffer.compare(
            Buffer.from(candidate.sortName),
            Buffer.from(after.v),
          ) > 0 ||
          (candidate.sortName === after.v && candidate.sourceKey > after.id)
        );
      })
      .slice(0, input.limit);
  });
}

describe("CRM people six-source keyset query (#1611)", () => {
  it("walks more than 2,000 rows exactly once while every source stays bounded", async () => {
    const perSource = 434;
    const total = perSource * CRM_PEOPLE_SOURCES.length;
    const data = new Map<CrmPeopleSource, CrmPeopleCandidate[]>(
      CRM_PEOPLE_SOURCES.map((source) => [
        source,
        Array.from({ length: perSource }, (_, index) =>
          makeCandidate(source, index),
        ),
      ]),
    );
    const loader = boundedLoader(data);
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;

    do {
      const page = await queryCrmPeopleCandidates(
        {
          eventId: "evt-a",
          organizationId: "org-a",
          q: "",
          kind: null,
          cursor,
          pageSize: 100,
          includeOrganizationProspects: true,
        },
        loader,
      );
      for (const candidate of page.candidates) {
        expect(seen.has(candidate.sourceKey)).toBe(false);
        seen.add(candidate.sourceKey);
      }
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThan(40);
    } while (cursor);

    expect(seen.size).toBe(total);
    expect(new Set(loader.mock.calls.map(([source]) => source))).toEqual(
      new Set(CRM_PEOPLE_SOURCES),
    );
    for (const [, input] of loader.mock.calls) {
      expect(input.limit).toBe(101);
    }
  });

  it("merges all six sources by equal-name source key and reports fallback sources", async () => {
    const data = new Map<CrmPeopleSource, CrmPeopleCandidate[]>(
      [
        "contact",
        "registration",
        "speaker",
        "sponsor",
        "vendor",
        "volunteer",
      ].map((source, index) => [
        source as CrmPeopleSource,
        [makeCandidate(source as CrmPeopleSource, index, "same name")],
      ]),
    );
    const loader = boundedLoader(data);
    const page = await queryCrmPeopleCandidates(
      {
        eventId: "evt-a",
        organizationId: "org-a",
        q: "",
        kind: null,
        cursor: null,
        pageSize: 6,
        includeOrganizationProspects: true,
      },
      loader,
    );

    expect(page.candidates.map((row) => row.sourceKey)).toEqual([
      "contact:000000",
      "registration:000001",
      "speaker:000002",
      "sponsor:000003",
      "vendor:000004",
      "volunteer:000005",
    ]);
    expect(page.legacyFallbackSources).toEqual([
      "registration",
      "speaker",
      "sponsor",
      "vendor",
      "volunteer",
    ]);
  });

  it("continues from the tuple cursor when the prior row was deleted", async () => {
    const rows = [0, 1, 2, 3, 4].map((n) =>
      makeCandidate("registration", n, "same name"),
    );
    const data = new Map<CrmPeopleSource, CrmPeopleCandidate[]>([
      ["registration", rows],
    ]);
    const loader = boundedLoader(data);
    const first = await queryCrmPeopleCandidates(
      {
        eventId: "evt-a",
        organizationId: null,
        q: "",
        kind: "REGISTRATION",
        cursor: null,
        pageSize: 2,
        includeOrganizationProspects: true,
      },
      loader,
    );
    expect(first.candidates.map((row) => row.sourceKey)).toEqual([
      "registration:000000",
      "registration:000001",
    ]);

    data.set(
      "registration",
      rows.filter((row) => row.sourceKey !== "registration:000001"),
    );
    const second = await queryCrmPeopleCandidates(
      {
        eventId: "evt-a",
        organizationId: null,
        q: "",
        kind: "REGISTRATION",
        cursor: first.nextCursor,
        pageSize: 2,
        includeOrganizationProspects: true,
      },
      loader,
    );
    expect(second.candidates.map((row) => row.sourceKey)).toEqual([
      "registration:000002",
      "registration:000003",
    ]);
  });

  it("does not repeat rows when a display name exceeds the cursor value bound", async () => {
    const sharedPrefix = "a".repeat(CRM_PEOPLE_SORT_NAME_MAX);
    const rows = [
      makeCandidate("registration", 1, `${sharedPrefix} first`),
      makeCandidate("registration", 2, `${sharedPrefix} second`),
      makeCandidate("registration", 3, `${sharedPrefix} third`),
    ];
    const loader = boundedLoader(
      new Map<CrmPeopleSource, CrmPeopleCandidate[]>([["registration", rows]]),
    );
    const seen: string[] = [];
    let cursor: string | null = null;

    do {
      const page = await queryCrmPeopleCandidates(
        {
          eventId: "evt-a",
          organizationId: null,
          q: "",
          kind: "REGISTRATION",
          cursor,
          pageSize: 1,
          includeOrganizationProspects: true,
        },
        loader,
      );
      seen.push(...page.candidates.map((candidate) => candidate.sourceKey));
      cursor = page.nextCursor;
    } while (cursor);

    expect(seen).toEqual([
      "registration:000001",
      "registration:000002",
      "registration:000003",
    ]);
    expect(
      rows.every((row) => row.name.length > CRM_PEOPLE_SORT_NAME_MAX),
    ).toBe(true);
    expect(
      rows.every(
        (row) => Array.from(row.sortName).length === CRM_PEOPLE_SORT_NAME_MAX,
      ),
    ).toBe(true);
  });

  it("keeps the worst-case CRM cursor inside the shared token ceiling", () => {
    const cursor = encodeCrmPeopleCursor({
      v: "\u{10ffff}".repeat(CRM_PEOPLE_SORT_NAME_MAX),
      id: "x".repeat(64),
    });

    expect(cursor.length).toBe(506);
    expect(decodeCrmPeopleCursor(cursor)).toEqual({
      v: "\u{10ffff}".repeat(CRM_PEOPLE_SORT_NAME_MAX),
      id: "x".repeat(64),
    });
  });

  it.each([
    ["CJK", "界"],
    ["astral emoji", "😀"],
  ])(
    "advances past 200-code-point %s names without resetting the cursor",
    async (_label, character) => {
      const longName = character.repeat(200);
      const rows = [
        makeCandidate("registration", 1, longName),
        makeCandidate("registration", 2, longName),
      ];
      const loader = boundedLoader(
        new Map<CrmPeopleSource, CrmPeopleCandidate[]>([
          ["registration", rows],
        ]),
      );

      const first = await queryCrmPeopleCandidates(
        {
          eventId: "evt-a",
          organizationId: null,
          q: "",
          kind: "REGISTRATION",
          cursor: null,
          pageSize: 1,
          includeOrganizationProspects: true,
        },
        loader,
      );
      expect(first.nextCursor).not.toBeNull();
      expect(first.nextCursor?.length).toBeLessThanOrEqual(512);
      expect(decodeCrmPeopleCursor(first.nextCursor)).toEqual({
        v: rows[0].sortName,
        id: rows[0].sourceKey,
      });
      expect(Array.from(rows[0].sortName)).toHaveLength(
        CRM_PEOPLE_SORT_NAME_MAX,
      );

      const second = await queryCrmPeopleCandidates(
        {
          eventId: "evt-a",
          organizationId: null,
          q: "",
          kind: "REGISTRATION",
          cursor: first.nextCursor,
          pageSize: 1,
          includeOrganizationProspects: true,
        },
        loader,
      );
      expect(second.candidates.map((candidate) => candidate.sourceKey)).toEqual(
        ["registration:000002"],
      );
      expect(loader.mock.calls[1][1].after).toEqual({
        v: rows[0].sortName,
        id: rows[0].sourceKey,
      });
    },
  );

  it("rejects a source loader that violates pageSize+1", async () => {
    await expect(
      queryCrmPeopleCandidates(
        {
          eventId: "evt-a",
          organizationId: null,
          q: "",
          kind: "REGISTRATION",
          cursor: null,
          pageSize: 50,
          includeOrganizationProspects: true,
        },
        async (source, input) =>
          Array.from({ length: input.limit + 1 }, (_, index) =>
            makeCandidate(source, index),
          ),
      ),
    ).rejects.toThrow("exceeded its 51-row query bound");
  });

  it("caps the maximum page to six pageSize+1 source batches", async () => {
    const loader = vi.fn(async (source: CrmPeopleSource, input) =>
      Array.from({ length: input.limit }, (_, index) =>
        makeCandidate(source, index),
      ),
    );
    const page = await queryCrmPeopleCandidates(
      {
        eventId: "evt-a",
        organizationId: "org-a",
        q: "",
        kind: null,
        cursor: null,
        pageSize: 200,
        includeOrganizationProspects: true,
      },
      loader,
    );

    expect(loader).toHaveBeenCalledTimes(CRM_PEOPLE_SOURCES.length);
    expect(loader.mock.calls.every(([, input]) => input.limit === 201)).toBe(
      true,
    );
    expect(page.candidates).toHaveLength(200);
    expect(page.nextCursor).not.toBeNull();
  });

  it("builds parameterized, event/org-scoped anti-dedupe queries", () => {
    const input = {
      eventId: "evt-a",
      organizationId: "org-a",
      q: "vip%_",
      kind: null,
      cursor: null,
      pageSize: 50,
      includeOrganizationProspects: true,
      after: { v: "ada", id: "contact:c-1" },
      limit: 51,
    };
    const registration = buildCrmPeopleSourceQuery("registration", input);
    const speaker = buildCrmPeopleSourceQuery("speaker", input);
    const sponsor = buildCrmPeopleSourceQuery("sponsor", input);
    const vendor = buildCrmPeopleSourceQuery("vendor", input);
    const volunteer = buildCrmPeopleSourceQuery("volunteer", input);

    for (const query of [registration, speaker, sponsor, vendor, volunteer]) {
      expect(query.sql).toContain('"EligibleContacts"');
      expect(query.sql).toContain('actual_link."subjectKind"');
      expect(query.sql).toContain("ROW_NUMBER() OVER");
      expect(query.sql).toContain('candidate."sortName" COLLATE "C"');
      expect(query.sql).toContain("LEFT(LOWER(TRIM(");
      expect(query.sql).toContain("LIMIT ?");
      expect(query.values).toContain("evt-a");
      expect(query.values).toContain("org-a");
      expect(query.values).toContain(51);
      expect(query.values).not.toContain("vip%_");
      expect(query.values).toContain("%vip\\%\\_%");
    }
    expect(speaker.sql).toContain('FROM "Registration"');
    expect(sponsor.sql).toContain('FROM "CfpSubmission"');
    expect(vendor.sql).toContain('JOIN "Sponsor"');
    expect(volunteer.sql).toContain('FROM "Vendor"');
  });

  it("removes the organization-wide prospect branch in strict event mode", () => {
    const base = {
      eventId: "evt-a",
      organizationId: "org-a",
      q: "",
      kind: "PARTNER",
      cursor: null,
      pageSize: 50,
      after: null,
      limit: 51,
    };
    const broad = buildCrmPeopleSourceQuery("contact", {
      ...base,
      includeOrganizationProspects: true,
    });
    const strict = buildCrmPeopleSourceQuery("contact", {
      ...base,
      includeOrganizationProspects: false,
    });

    expect(broad.sql).toContain('c."isProspect" = TRUE');
    expect(strict.sql).not.toContain('c."isProspect" = TRUE');
    expect(strict.sql).toContain('eligible_link."eventId" = ?');
    expect(strict.values).toContain("evt-a");
    expect(strict.values).toContain("org-a");
  });

  it("applies kind filtering before querying unrelated legacy sources", async () => {
    const loader = boundedLoader(new Map());
    await queryCrmPeopleCandidates(
      {
        eventId: "evt-a",
        organizationId: "org-a",
        q: "",
        kind: "SPEAKER",
        cursor: null,
        pageSize: 50,
        includeOrganizationProspects: true,
      },
      loader,
    );
    expect(loader.mock.calls.map(([source]) => source)).toEqual([
      "contact",
      "speaker",
    ]);
  });

  it("hydrates only selected page candidates and fails closed on omissions", async () => {
    const candidates = Array.from({ length: 50 }, (_, index) =>
      makeCandidate("registration", index),
    );
    const hydrationLoader = vi.fn(
      async (_eventId: string, selected: CrmPeopleCandidate[]) =>
        selected.map((candidate): CrmPeopleHydration => ({
          candidateKey: candidate.sourceKey,
          kinds: ["REGISTRATION"],
          roles: ["Attendee"],
          contactTags: [],
          assignedTags: [],
          openTaskCount: 0,
          primaryKind: "REGISTRATION",
          primaryId: candidate.subjectId,
        })),
    );
    const result = await hydrateCrmPeopleCandidates(
      "evt-a",
      candidates,
      hydrationLoader,
    );
    expect(hydrationLoader).toHaveBeenCalledWith("evt-a", candidates);
    expect(result.size).toBe(50);

    await expect(
      hydrateCrmPeopleCandidates("evt-a", candidates, async () => []),
    ).rejects.toThrow("Missing CRM people hydration");
  });

  it("encodes the normalized name and source key in the cursor", async () => {
    const loader = boundedLoader(
      new Map([
        [
          "registration",
          [
            makeCandidate("registration", 1, "ada"),
            makeCandidate("registration", 2, "grace"),
          ],
        ],
      ]),
    );
    const page = await queryCrmPeopleCandidates(
      {
        eventId: "evt-a",
        organizationId: null,
        q: "",
        kind: "REGISTRATION",
        cursor: null,
        pageSize: 1,
        includeOrganizationProspects: true,
      },
      loader,
    );
    expect(decodeCrmPeopleCursor(page.nextCursor)).toEqual({
      v: "ada",
      id: "registration:000001",
    });
  });
});
