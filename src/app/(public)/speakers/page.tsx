/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

// Same as /events: force-dynamic so build-time prerender does not need
// DATABASE_URL (Prisma query runs per request at runtime).
export const dynamic = "force-dynamic";

import { SpeakerDirectoryClient } from "@/components/speaker-directory-client";
import {
  buildDirectorySpeakers,
  fetchAllPublishedSpeakerSessions,
} from "@/lib/speaker-directory";
import { loadLinkedSpeakerProfiles } from "@/lib/speaker-linked-profiles";

export async function generateMetadata() {
  return {
    title: "Speaker Directory",
    description:
      "Browse speakers across every published ConferenceOS event",
  };
}

/**
 * Site-wide, cross-event speaker directory at /speakers.
 * Not event-scoped — reuses the former event directory query + cards.
 */
export default async function SitewideSpeakerDirectoryPage() {
  const sessions = await fetchAllPublishedSpeakerSessions();
  const profiles = await loadLinkedSpeakerProfiles(
    sessions.map((session) => session.speakerClerkUserId),
  );
  const speakers = buildDirectorySpeakers(sessions, profiles);

  return (
    <div className="container mx-auto px-4 py-12">
      <div className="text-center mb-10">
        <h1 className="text-3xl font-bold mb-2">Speaker Directory</h1>
        <p className="text-muted-foreground">
          All speakers across every published event
        </p>
      </div>
      <SpeakerDirectoryClient speakers={speakers} />
    </div>
  );
}
