/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfileForm } from "../../src/app/(public)/profile/profile-form";
import { SpeakerDirectoryClient } from "../../src/app/(public)/events/[eventSlug]/speakers/directory/SpeakerDirectoryClient";
import type { DirectorySpeaker } from "../../src/app/(public)/events/[eventSlug]/speakers/directory/page";

describe("social profile surfaces", () => {
  it("renders the YouTube field in the attendee profile form", () => {
    const markup = renderToStaticMarkup(
      createElement(ProfileForm, {
        initialProfile: {
          city: "",
          state: "",
          workplace: "",
          jobTitle: "",
          bio: "",
          avatarUrl: "",
          xHandle: "",
          linkedinUrl: "",
          githubUrl: "",
          youtubeUrl: "https://youtube.com/@ada",
          websiteUrl: "",
        },
      })
    );

    expect(markup).toContain('name="youtubeUrl"');
    expect(markup).toContain('name="avatarUrl"');
    expect(markup).toContain('value="https://youtube.com/@ada"');
  });

  it("renders accessible social links for a directory speaker", () => {
    const speaker: DirectorySpeaker = {
      name: "Ada Lovelace",
      photo: null,
      organization: "Analytical Engines",
      jobTitle: "Programmer",
      linkedinUrl: "https://linkedin.com/in/ada",
      xHandle: "@ada",
      youtubeUrl: "https://youtube.com/@ada",
      websiteUrl: "https://ada.example.com",
      talks: [
        {
          sessionId: "session-1",
          title: "Computing Beyond Arithmetic",
          year: 2027,
          eventName: "All Things AI 2027",
          eventSlug: "all-things-ai-2027",
          sessionType: "KEYNOTE",
        },
      ],
      totalAppearances: 1,
    };

    const markup = renderToStaticMarkup(
      createElement(SpeakerDirectoryClient, { speakers: [speaker] })
    );

    expect(markup).toContain('aria-label="Ada Lovelace on LinkedIn"');
    expect(markup).toContain('href="https://x.com/ada"');
    expect(markup).toContain('aria-label="Ada Lovelace on YouTube"');
    expect(markup).toContain('aria-label="Ada Lovelace&#x27;s website"');
    expect(markup).toContain('aria-label="Ada Lovelace avatar"');
    expect(markup).toContain('AL');
    expect(markup.match(/fill="currentColor"/g)).toHaveLength(4);
  });
});
