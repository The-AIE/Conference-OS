/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";

import sessions from "../../prisma/seed-data/sessions-2026.json";

// seedExampleArchive2026 maps a fixture `type` through a fixed table
// (workshop, keynote, session, deep-thoughts, demo, lightning, social); an
// unlisted type silently becomes a TALK. Keep the sample archive's categories
// explicit so the seeded schedule matches what the fixture describes.
const MAPPED_TYPES = new Set([
  "workshop",
  "keynote",
  "session",
  "deep-thoughts",
  "demo",
  "lightning",
  "social",
]);

describe("example archive session types", () => {
  it("uses only types the archive seeder maps explicitly", () => {
    for (const session of sessions as Array<{ slug: string; type: string }>) {
      expect(MAPPED_TYPES.has(session.type), session.slug).toBe(true);
    }
  });

  it("categorises the opening session as a keynote", () => {
    const opening = (sessions as Array<{ slug: string; type: string }>).find(
      (session) => session.slug === "opening-the-example-conf-archive",
    );
    expect(opening?.type).toBe("keynote");
  });
});
