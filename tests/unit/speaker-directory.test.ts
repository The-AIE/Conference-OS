/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from "vitest";
import {
  fetchAllPublishedSpeakerSessions,
  buildDirectorySpeakers,
  type DirectorySessionInput,
} from "../../src/lib/speaker-directory";
import { slugify } from "../../src/lib/slug";

function session(
  overrides: Partial<DirectorySessionInput> & {
    id: string;
    speakerName: string;
    title: string;
  }
): DirectorySessionInput {
  return {
    speakerPhoto: null,
    sessionType: "TALK",
    event: {
      name: "Example Conf 2027",
      slug: "example-conf-2027",
      startDate: new Date("2027-05-01T12:00:00Z"),
    },
    cfpSubmission: null,
    ...overrides,
  };
}

describe("buildDirectorySpeakers", () => {
  it("dedupes speakers by lowercase name and sorts A-Z", () => {
    const speakers = buildDirectorySpeakers([
      session({
        id: "s2",
        speakerName: "Zoe Pattern",
        title: "Later Talk",
        event: {
          name: "Example Conf 2027",
          slug: "example-conf-2027",
          startDate: new Date("2027-05-01"),
        },
      }),
      // Newest-first: first-seen casing + profile fields win.
      session({
        id: "s3",
        speakerName: "Alex Rivera",
        title: "Keynote",
        sessionType: "KEYNOTE",
        event: {
          name: "Example Conf 2027",
          slug: "example-conf-2027",
          startDate: new Date("2027-05-01"),
        },
        cfpSubmission: {
          organization: "Acme Corp",
          jobTitle: "Programmer",
          photoUrl: "https://example.com/alex.jpg",
          linkedinUrl: "https://example.org/in/alex-rivera",
          xHandle: "@alex",
          youtubeUrl: null,
          websiteUrl: null,
        },
      }),
      session({
        id: "s1",
        speakerName: "alex rivera",
        title: "First Talk",
        event: {
          name: "Example Conf 2026",
          slug: "example-conf-2026",
          startDate: new Date("2026-05-01"),
        },
      }),
    ]);

    expect(speakers.map((s) => s.name)).toEqual(["Alex Rivera", "Zoe Pattern"]);
    const ada = speakers[0];
    expect(ada.totalAppearances).toBe(2);
    expect(ada.talks).toHaveLength(2);
    expect(ada.organization).toBe("Acme Corp");
    expect(ada.jobTitle).toBe("Programmer");
    expect(ada.photo).toBe("https://example.com/alex.jpg");
    expect(ada.linkedinUrl).toBe("https://example.org/in/alex-rivera");
    expect(ada.xHandle).toBe("@alex");
  });

  it("fills missing profile fields from a later session row", () => {
    const speakers = buildDirectorySpeakers([
      session({
        id: "s1",
        speakerName: "Alex Rivera",
        title: "Talk A",
        speakerPhoto: null,
        cfpSubmission: null,
      }),
      session({
        id: "s2",
        speakerName: "Alex Rivera",
        title: "Talk B",
        cfpSubmission: {
          organization: "Acme Corp",
          jobTitle: "Programmer",
          photoUrl: "https://example.com/alex.jpg",
          linkedinUrl: null,
          xHandle: null,
          youtubeUrl: "https://example.org/videos/alex",
          websiteUrl: "https://alex.example.com",
        },
      }),
    ]);

    expect(speakers).toHaveLength(1);
    expect(speakers[0].organization).toBe("Acme Corp");
    expect(speakers[0].jobTitle).toBe("Programmer");
    expect(speakers[0].photo).toBe("https://example.com/alex.jpg");
    expect(speakers[0].youtubeUrl).toBe("https://example.org/videos/alex");
    expect(speakers[0].websiteUrl).toBe("https://alex.example.com");
    expect(speakers[0].totalAppearances).toBe(2);
  });

  it("does not fill a shared name card from another account's proposal", () => {
    const recent = session({
      id: "new", title: "Recent", speakerName: "Ada Lovelace", speakerClerkUserId: "new-account",
    });
    const older = session({
      id: "old", title: "Earlier", speakerName: "ADA LOVELACE", speakerClerkUserId: "old-account",
      cfpSubmission: {
        organization: "Other company", jobTitle: "Other title", photoUrl: "/other.jpg",
        linkedinUrl: "/in/other", xHandle: "@other", youtubeUrl: "/other", websiteUrl: "/site",
      },
    });
    for (const rows of [[recent, older], [older, recent]]) {
      const [card] = buildDirectorySpeakers(rows);
      expect(card).toMatchObject({
        totalAppearances: 2, photo: null, organization: null, jobTitle: null,
        linkedinUrl: null, xHandle: null, youtubeUrl: null, websiteUrl: null,
      });
    }
    const unlinked = { ...recent, speakerClerkUserId: null, speakerPhoto: "/unlinked.jpg" };
    for (const rows of [[older, unlinked], [unlinked, older]]) {
      const [linked] = buildDirectorySpeakers(rows);
      expect(linked).toMatchObject({ photo: "/other.jpg", organization: "Other company" });
    }
    const [same] = buildDirectorySpeakers([recent, { ...older, speakerClerkUserId: "new-account" }]);
    expect(same.photo).toBe("/other.jpg");
  });

  it("skips sessions without a speaker name", () => {
    const speakers = buildDirectorySpeakers([
      session({
        id: "s1",
        speakerName: null as unknown as string,
        title: "No Speaker",
      }),
      {
        id: "s2",
        title: "Has Speaker",
        speakerName: null,
        speakerPhoto: null,
        sessionType: "TALK",
        event: {
          name: "Example Conf",
          slug: "example-conf",
          startDate: new Date("2027-01-01"),
        },
        cfpSubmission: null,
      },
    ]);
    expect(speakers).toEqual([]);
  });

  it("keeps slugify(name) anchors stable for deep links", () => {
    const speakers = buildDirectorySpeakers([
      session({
        id: "s1",
        speakerName: "Alex Rivera",
        title: "Talk",
      }),
    ]);
    expect(slugify(speakers[0].name)).toBe("alex-rivera");
  });
});

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { session: { findMany } } }));

describe("published directory presenter attribution", () => {
  it.each([
    [null, "replacement", "Ada Lovelace", false],
    ["original", "replacement", "Ada Lovelace", false],
    [null, null, "New Presenter", false],
    [null, null, "Ada Lovelace", true],
    ["original", "original", "Ada L.", true],
  ] as const)("checks the CFP owner %s against %s and %s", async (clerkUserId, speakerClerkUserId, speakerName, matches) => {
    const profile = {
      organization: "Example", jobTitle: "Engineer", photoUrl: "/ada.jpg",
      linkedinUrl: "/in/ada", xHandle: "@ada", youtubeUrl: "/ada", websiteUrl: "/site",
    };
    findMany.mockResolvedValueOnce([{
      id: "s1", title: "Talk", sessionType: "TALK", eventId: "e1",
      speakerName, speakerClerkUserId, speakerPhoto: null,
      event: { name: "Conf", slug: "conf", startDate: new Date("2027-04-01"), endDate: new Date("2027-04-03") },
      startTime: new Date("2027-04-02T10:00Z"), endTime: new Date("2027-04-02T11:00Z"),
      cfpSubmission: { ...profile, firstName: "Ada", lastName: "Lovelace", clerkUserId, sessionId: "s1", eventId: "e1" },
    }]);
    const rows = await fetchAllPublishedSpeakerSessions();
    expect(rows[0].cfpSubmission).toEqual(matches ? profile : null);
    const [card] = buildDirectorySpeakers(rows);
    expect(card.name).toBe(speakerName);
    expect(card.photo).toBe(matches ? profile.photoUrl : null);
    expect(card.talks).toHaveLength(1);
  });
});
