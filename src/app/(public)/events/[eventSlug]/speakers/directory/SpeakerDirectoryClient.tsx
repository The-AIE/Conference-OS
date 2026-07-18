"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useMemo } from "react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SocialIcon } from "@/components/social-icon";
import { slugify } from "@/lib/slug";
import type { DirectorySpeaker } from "./page";

type SortMode = "name" | "appearances";

export function SpeakerDirectoryClient({
  speakers,
}: {
  speakers: DirectorySpeaker[];
  currentEventSlug?: string;
}) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortMode>("name");

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    let results = speakers;

    if (q) {
      results = speakers.filter((s) => {
        if (s.name.toLowerCase().includes(q)) return true;
        if (s.organization?.toLowerCase().includes(q)) return true;
        if (s.jobTitle?.toLowerCase().includes(q)) return true;
        if (s.talks.some((t) => t.title.toLowerCase().includes(q))) return true;
        return false;
      });
    }

    if (sortBy === "appearances") {
      return [...results].sort(
        (a, b) => b.totalAppearances - a.totalAppearances
      );
    }
    return [...results].sort((a, b) => a.name.localeCompare(b.name));
  }, [speakers, query, sortBy]);

  return (
    <div>
      {/* Search and sort controls */}
      <div className="flex flex-col sm:flex-row gap-3 mb-8 max-w-2xl mx-auto">
        <div className="flex-1">
          <Input
            placeholder="Search by name, organization, or talk topic..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full"
          />
        </div>
        <div className="flex gap-2">
          <Button
            variant={sortBy === "name" ? "default" : "outline"}
            size="sm"
            onClick={() => setSortBy("name")}
          >
            A-Z
          </Button>
          <Button
            variant={sortBy === "appearances" ? "default" : "outline"}
            size="sm"
            onClick={() => setSortBy("appearances")}
          >
            Most Talks
          </Button>
        </div>
      </div>

      <p className="text-sm text-muted-foreground mb-6 text-center">
        {filtered.length} speaker{filtered.length !== 1 ? "s" : ""} found
      </p>

      {/* Speaker list */}
      <div className="space-y-4 max-w-4xl mx-auto">
        {filtered.map((speaker) => (
          <div
            key={speaker.name}
            id={slugify(speaker.name)}
            className="scroll-mt-24 rounded-xl bg-card ring-1 ring-foreground/10 p-5 flex flex-col sm:flex-row gap-4"
          >
            {/* Photo and basic info */}
            <div className="flex items-start gap-4 sm:w-64 shrink-0">
              {speaker.photo ? (
                <img
                  src={speaker.photo}
                  alt={speaker.name}
                  className="w-14 h-14 rounded-full object-cover ring-1 ring-foreground/10 shrink-0"
                />
              ) : (
                <div className="w-14 h-14 rounded-full bg-muted flex items-center justify-center ring-1 ring-foreground/10 shrink-0">
                  <span className="text-lg font-bold text-muted-foreground">
                    {speaker.name
                      .split(" ")
                      .map((n) => n[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase()}
                  </span>
                </div>
              )}
              <div className="min-w-0">
                <h3 className="font-semibold text-sm">{speaker.name}</h3>
                {(speaker.jobTitle || speaker.organization) && (
                  <p className="text-xs text-muted-foreground line-clamp-2">
                    {[speaker.jobTitle, speaker.organization]
                      .filter(Boolean)
                      .join(" at ")}
                  </p>
                )}
                {speaker.totalAppearances > 1 && (
                  <Badge variant="secondary" className="mt-1 text-xs">
                    {speaker.totalAppearances} talks
                  </Badge>
                )}
                {(speaker.linkedinUrl ||
                  speaker.xHandle ||
                  speaker.youtubeUrl ||
                  speaker.websiteUrl) && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {speaker.linkedinUrl && (
                      <a
                        href={speaker.linkedinUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${speaker.name} on LinkedIn`}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <SocialIcon platform="linkedin" className="h-4 w-4" />
                      </a>
                    )}
                    {speaker.xHandle && (
                      <a
                        href={`https://x.com/${speaker.xHandle.replace(/^@/, "")}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${speaker.name} on X`}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <SocialIcon platform="x" className="h-4 w-4" />
                      </a>
                    )}
                    {speaker.youtubeUrl && (
                      <a
                        href={speaker.youtubeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${speaker.name} on YouTube`}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <SocialIcon platform="youtube" className="h-4 w-4" />
                      </a>
                    )}
                    {speaker.websiteUrl && (
                      <a
                        href={speaker.websiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${speaker.name}'s website`}
                        className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <SocialIcon platform="website" className="h-4 w-4" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Talks list */}
            <div className="flex-1 space-y-2">
              {speaker.talks.map((talk, i) => (
                <div
                  key={`${talk.sessionId}-${i}`}
                  className="flex items-start gap-2 text-sm"
                >
                  <Badge variant="outline" className="text-xs shrink-0 mt-0.5">
                    {talk.year}
                  </Badge>
                  <div className="min-w-0">
                    <Link
                      href={`/events/${talk.eventSlug}/sessions#session-${talk.sessionId}`}
                      className="hover:underline font-medium text-sm line-clamp-1"
                    >
                      {talk.title}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {talk.eventName}
                      {" \u00B7 "}
                      {talk.sessionType.replace(/_/g, " ")}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}

        {filtered.length === 0 && (
          <p className="text-center text-muted-foreground py-12">
            No speakers match your search.
          </p>
        )}
      </div>
    </div>
  );
}
