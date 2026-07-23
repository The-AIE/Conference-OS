"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import Link from "next/link";
import { PersonAvatar } from "@/components/person-avatar";
import { slugify } from "@/lib/slug";

export type SpeakerCardTalk = {
  title: string;
  sessionType: string;
  startTime: string;
  roomName?: string | null;
  sessionId: string;
};

export interface SpeakerCardProps {
  speakerName: string;
  speakerPhoto?: string | null;
  jobTitle?: string | null;
  organization?: string | null;
  /** @deprecated Prefer `talks` for multi-session speakers. */
  talkTitle?: string;
  /** @deprecated Prefer `talks`. */
  sessionType?: string;
  /** @deprecated Prefer `talks`. */
  startTime?: string;
  /** @deprecated Prefer `talks`. */
  roomName?: string | null;
  /** @deprecated Prefer `talks`. */
  sessionId?: string;
  eventSlug: string;
  /** One or more talks; multi-talk speakers list once with titles as body links. */
  talks?: SpeakerCardTalk[];
  /** For returning speakers */
  appearances?: number;
  years?: number[];
}

function formatSessionTime(startTime: string): string {
  return new Date(startTime).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function SpeakerCard({
  speakerName,
  speakerPhoto,
  jobTitle,
  organization,
  talkTitle,
  sessionType,
  startTime,
  roomName,
  sessionId,
  eventSlug,
  talks: talksProp,
  appearances,
  years,
}: SpeakerCardProps) {
  const [flipped, setFlipped] = useState(false);

  const talks: SpeakerCardTalk[] =
    talksProp && talksProp.length > 0
      ? talksProp
      : talkTitle && sessionType && startTime && sessionId
        ? [
            {
              title: talkTitle,
              sessionType,
              startTime,
              roomName,
              sessionId,
            },
          ]
        : [];

  const primary = talks[0];
  const subtitle = [jobTitle, organization].filter(Boolean).join(" at ");
  const badgeType = primary?.sessionType ?? sessionType ?? "SESSION";
  const speakerAnchor = slugify(speakerName);
  const profileHref = `/events/${eventSlug}/speakers/${speakerAnchor}`;

  return (
    <div
      id={speakerAnchor}
      className="group w-full max-w-[200px] sm:max-w-[250px] mx-auto scroll-mt-24"
      style={{ perspective: "1000px" }}
      onClick={() => setFlipped((f) => !f)}
      onMouseEnter={() => setFlipped(true)}
      onMouseLeave={() => setFlipped(false)}
    >
      <div
        className="relative w-full aspect-[3/4] cursor-pointer transition-transform duration-500"
        style={{
          transformStyle: "preserve-3d",
          transform: flipped ? "rotateY(180deg)" : "rotateY(0deg)",
        }}
      >
        {/* Front */}
        <div
          className="absolute inset-0 rounded-xl bg-card ring-1 ring-foreground/10 overflow-hidden flex flex-col items-center justify-center p-5 text-center"
          style={{ backfaceVisibility: "hidden" }}
        >
          <PersonAvatar
            name={speakerName}
            uploadedAvatarUrl={speakerPhoto}
            className="mb-4 h-20 w-20 text-2xl ring-2 ring-primary/20 sm:h-28 sm:w-28 sm:text-3xl"
          />
          <h3 className="font-semibold text-sm leading-tight mb-1">
            <Link
              href={profileHref}
              className="hover:text-primary hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              {speakerName}
            </Link>
          </h3>
          {subtitle && (
            <p className="text-xs text-muted-foreground line-clamp-2">{subtitle}</p>
          )}
          <Badge variant="secondary" className="mt-3 text-xs">
            {badgeType.replace(/_/g, " ")}
          </Badge>
          {talks.length > 1 && (
            <Badge variant="outline" className="mt-2 text-xs">
              {talks.length} talks
            </Badge>
          )}
          {appearances && appearances > 1 && (
            <Badge variant="outline" className="mt-2 text-xs">
              {appearances}x Speaker
              {years && years.length > 0 && ` (${years.join(", ")})`}
            </Badge>
          )}
        </div>

        {/* Back — talk titles are body links, not sibling headings */}
        <div
          className="absolute inset-0 rounded-xl bg-card ring-1 ring-foreground/10 overflow-hidden flex flex-col justify-center p-5"
          style={{
            backfaceVisibility: "hidden",
            transform: "rotateY(180deg)",
          }}
        >
          <p className="text-xs uppercase tracking-wider text-muted-foreground mb-2 font-medium">
            {talks.length > 1 ? "Talks" : "Talk"}
          </p>
          <ul className="mb-4 space-y-2">
            {talks.map((talk) => (
              <li key={talk.sessionId}>
                <Link
                  href={`/events/${eventSlug}/schedule#session-${talk.sessionId}`}
                  className="font-semibold text-sm leading-snug line-clamp-3 text-foreground underline-offset-2 hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {talk.title}
                </Link>
                <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="w-3.5 h-3.5 shrink-0"
                      aria-hidden
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 18a8 8 0 100-16 8 8 0 000 16zm.75-13a.75.75 0 00-1.5 0v5c0 .414.336.75.75.75h4a.75.75 0 000-1.5h-3.25V5z"
                        clipRule="evenodd"
                      />
                    </svg>
                    <span>{formatSessionTime(talk.startTime)}</span>
                  </div>
                  {talk.roomName && (
                    <div className="flex items-center gap-1.5">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                        className="w-3.5 h-3.5 shrink-0"
                        aria-hidden
                      >
                        <path
                          fillRule="evenodd"
                          d="M9.69 18.933l.003.001C9.89 19.02 10 19 10 19s.11.02.308-.066l.002-.001.006-.003.018-.008a5.741 5.741 0 00.281-.14c.186-.096.446-.24.757-.433.62-.384 1.445-.966 2.274-1.765C15.302 14.988 17 12.493 17 9A7 7 0 103 9c0 3.492 1.698 5.988 3.355 7.584a13.731 13.731 0 002.273 1.765 11.842 11.842 0 00.976.544l.062.029.018.008.006.003zM10 11.25a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5z"
                          clipRule="evenodd"
                        />
                      </svg>
                      <span>{talk.roomName}</span>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>

          <div className="flex flex-col gap-2">
            <Link
              href={profileHref}
              className="inline-flex items-center justify-center rounded-lg border border-primary/30 bg-primary/5 text-primary text-xs font-medium h-7 px-3 hover:bg-primary/10 transition-colors"
              onClick={(e) => e.stopPropagation()}
            >
              Speaker profile
            </Link>
            {primary && (
              <Link
                href={`/events/${eventSlug}/schedule#session-${primary.sessionId}`}
                className="inline-flex items-center justify-center rounded-lg bg-primary text-primary-foreground text-xs font-medium h-7 px-3 hover:bg-primary/90 transition-colors"
                onClick={(e) => e.stopPropagation()}
              >
                View in Schedule
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
