/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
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
      name: "All Things AI 2027",
      slug: "all-things-ai-2027",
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
          name: "ATA 2027",
          slug: "ata-2027",
          startDate: new Date("2027-05-01"),
        },
      }),
      // Newest-first: first-seen casing + profile fields win.
      session({
        id: "s3",
        speakerName: "Ada Lovelace",
        title: "Keynote",
        sessionType: "KEYNOTE",
        event: {
          name: "ATA 2027",
          slug: "ata-2027",
          startDate: new Date("2027-05-01"),
        },
        cfpSubmission: {
          organization: "Analytical Engines",
          jobTitle: "Programmer",
          photoUrl: "https://example.com/ada.jpg",
          linkedinUrl: "https://linkedin.com/in/ada",
          xHandle: "@ada",
          youtubeUrl: null,
          websiteUrl: null,
        },
      }),
      session({
        id: "s1",
        speakerName: "ada lovelace",
        title: "First Talk",
        event: {
          name: "ATA 2026",
          slug: "ata-2026",
          startDate: new Date("2026-05-01"),
        },
      }),
    ]);

    expect(speakers.map((s) => s.name)).toEqual(["Ada Lovelace", "Zoe Pattern"]);
    const ada = speakers[0];
    expect(ada.totalAppearances).toBe(2);
    expect(ada.talks).toHaveLength(2);
    expect(ada.organization).toBe("Analytical Engines");
    expect(ada.jobTitle).toBe("Programmer");
    expect(ada.photo).toBe("https://example.com/ada.jpg");
    expect(ada.linkedinUrl).toBe("https://linkedin.com/in/ada");
    expect(ada.xHandle).toBe("@ada");
  });

  it("fills missing profile fields from a later session row", () => {
    const speakers = buildDirectorySpeakers([
      session({
        id: "s1",
        speakerName: "Ada Lovelace",
        title: "Talk A",
        speakerPhoto: null,
        cfpSubmission: null,
      }),
      session({
        id: "s2",
        speakerName: "Ada Lovelace",
        title: "Talk B",
        cfpSubmission: {
          organization: "Analytical Engines",
          jobTitle: "Programmer",
          photoUrl: "https://example.com/ada.jpg",
          linkedinUrl: null,
          xHandle: null,
          youtubeUrl: "https://youtube.com/@ada",
          websiteUrl: "https://ada.example.com",
        },
      }),
    ]);

    expect(speakers).toHaveLength(1);
    expect(speakers[0].organization).toBe("Analytical Engines");
    expect(speakers[0].jobTitle).toBe("Programmer");
    expect(speakers[0].photo).toBe("https://example.com/ada.jpg");
    expect(speakers[0].youtubeUrl).toBe("https://youtube.com/@ada");
    expect(speakers[0].websiteUrl).toBe("https://ada.example.com");
    expect(speakers[0].totalAppearances).toBe(2);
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
          name: "ATA",
          slug: "ata",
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
        speakerName: "Ada Lovelace",
        title: "Talk",
      }),
    ]);
    expect(slugify(speakers[0].name)).toBe("ada-lovelace");
  });
});
