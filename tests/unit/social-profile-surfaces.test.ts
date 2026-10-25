/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfileForm } from "../../src/app/(public)/profile/profile-form";
import { SpeakerDirectoryClient } from "../../src/components/speaker-directory-client";
import type { DirectorySpeaker } from "../../src/lib/speaker-directory";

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
          youtubeUrl: "https://example.org/videos/alex",
          websiteUrl: "",
        },
      })
    );

    expect(markup).toContain('name="youtubeUrl"');
    expect(markup).toContain('name="avatarUrl"');
    expect(markup).toContain('value="https://example.org/videos/alex"');
  });

  it("renders accessible social links for a directory speaker", () => {
    const speaker: DirectorySpeaker = {
      name: "Alex Rivera",
      photo: null,
      organization: "Acme Corp",
      jobTitle: "Programmer",
      linkedinUrl: "https://example.org/in/alex-rivera",
      xHandle: "@alex",
      youtubeUrl: "https://example.org/videos/alex",
      websiteUrl: "https://alex.example.com",
      talks: [
        {
          sessionId: "session-1",
          title: "Opening Keynote",
          year: 2027,
          eventName: "Example Conf 2027",
          eventSlug: "example-conf-2027",
          sessionType: "KEYNOTE",
        },
      ],
      totalAppearances: 1,
    };

    const markup = renderToStaticMarkup(
      createElement(SpeakerDirectoryClient, { speakers: [speaker] })
    );

    expect(markup).toContain('aria-label="Alex Rivera on LinkedIn"');
    expect(markup).toContain('href="https://x.com/alex"');
    expect(markup).toContain('aria-label="Alex Rivera on YouTube"');
    expect(markup).toContain('aria-label="Alex Rivera&#x27;s website"');
    expect(markup).toContain('aria-label="Alex Rivera avatar"');
    expect(markup).toContain('AR');
    expect(markup.match(/fill="currentColor"/g)).toHaveLength(4);
  });
});
