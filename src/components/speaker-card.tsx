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
import { SpeakerTradingCardFace } from "@/components/speaker-portrait-frame";
import { slugify } from "@/lib/slug";
import {
  speakerProfileHref,
  speakerSessionHref,
} from "@/lib/speaker-session-href";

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
  /**
   * #661: Orbit = dense flip card; Broadside = large editorial portrait
   * with bio-style talk list (no flip, minimal motion).
   */
  visualTemplate?: 'orbit' | 'broadside';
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
  visualTemplate = "orbit",
}: SpeakerCardProps) {
  const [flipped, setFlipped] = useState(false);
  const isBroadside = visualTemplate === "broadside";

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
  const profileHref = speakerProfileHref(eventSlug, speakerAnchor);
  const primarySessionHref = primary
    ? speakerSessionHref(eventSlug, primary.sessionId)
    : null;

  // Broadside: editorial portrait — large face, talk list, no flip motion.
  if (isBroadside) {
    return (
      <article
        id={speakerAnchor}
        className="vt-speaker-card scroll-mt-24 w-full border-b border-stone-200 py-8"
        data-speaker-variant="portrait-editorial"
        data-testid="speaker-card"
      >
        <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
          <PersonAvatar
            name={speakerName}
            uploadedAvatarUrl={speakerPhoto}
            className="h-36 w-36 shrink-0 text-3xl ring-1 ring-stone-200 sm:h-40 sm:w-40 sm:text-4xl"
          />
          <div className="min-w-0 flex-1">
            <p className="vt-meta-label mb-2">
              {badgeType.replace(/_/g, " ")}
            </p>
            <h3 className="vt-hero-display text-2xl text-stone-950 sm:text-3xl">
              <Link
                href={profileHref}
                className="underline-offset-4 hover:underline"
              >
                {speakerName}
              </Link>
            </h3>
            {subtitle ? (
              <p className="mt-2 text-base text-stone-600">{subtitle}</p>
            ) : null}
            {talks.length > 0 ? (
              <ul className="mt-4 space-y-3">
                {talks.map((talk) => (
                  <li key={talk.sessionId}>
                    <Link
                      href={speakerSessionHref(eventSlug, talk.sessionId)}
                      className="vt-schedule-title text-base font-medium leading-snug text-stone-900 underline-offset-4 hover:underline"
                    >
                      {talk.title}
                    </Link>
                    <p className="mt-1 text-sm text-stone-500">
                      {formatSessionTime(talk.startTime)}
                      {talk.roomName ? ` · ${talk.roomName}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            ) : null}
            {appearances && appearances > 1 ? (
              <p className="mt-3 text-xs font-medium tracking-wide text-stone-500 uppercase">
                {appearances}x Speaker
                {years && years.length > 0 ? ` (${years.join(", ")})` : ""}
              </p>
            ) : null}
          </div>
        </div>
      </article>
    );
  }

  return (
    <div
      id={speakerAnchor}
      className="vt-speaker-card group mx-auto w-full max-w-[220px] scroll-mt-24 sm:max-w-[260px]"
      style={{ perspective: "1000px" }}
      data-speaker-variant="flip-dense"
      data-testid="speaker-card"
      onClick={() => setFlipped((f) => !f)}
      onMouseEnter={() => setFlipped(true)}
      onMouseLeave={() => setFlipped(false)}
    >
      <div
        className="relative aspect-[3/4] w-full cursor-pointer transition-transform duration-500 motion-reduce:transition-none"
        style={{
          transformStyle: "preserve-3d",
          transform: flipped ? "rotateY(180deg)" : "rotateY(0deg)",
        }}
      >
        {/* Front — painted portrait bleeds the card; name → profile; primary talk title → session (#833) */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={{ backfaceVisibility: "hidden" }}
        >
          <SpeakerTradingCardFace
            name={speakerName}
            photo={speakerPhoto}
            subtitle={subtitle || null}
            className="h-full aspect-auto"
            heading={
              <h3 className="text-sm font-semibold leading-tight text-white sm:text-base">
                <Link
                  href={profileHref}
                  className="underline-offset-2 hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {speakerName}
                </Link>
              </h3>
            }
          >
            {primary && primarySessionHref ? (
              <Link
                href={primarySessionHref}
                className="mt-2 line-clamp-2 text-xs font-medium leading-snug text-white/90 underline-offset-2 hover:underline"
                onClick={(e) => e.stopPropagation()}
              >
                {primary.title}
              </Link>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge
                variant="secondary"
                className="border-0 bg-white/15 text-[10px] text-white"
              >
                {badgeType.replace(/_/g, " ")}
              </Badge>
              {talks.length > 1 && (
                <button
                  type="button"
                  className="inline-flex items-center rounded-full border border-white/25 bg-white/10 px-2 py-0.5 text-[10px] font-medium text-white/85 hover:bg-white/20"
                  aria-pressed={flipped}
                  aria-label={`Show all ${talks.length} talks`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFlipped(true);
                  }}
                >
                  {talks.length} talks
                </button>
              )}
              {appearances && appearances > 1 && (
                <Badge
                  variant="outline"
                  className="border-white/30 text-[10px] text-white/85"
                >
                  {appearances}x Speaker
                  {years && years.length > 0 && ` (${years.join(", ")})`}
                </Badge>
              )}
            </div>
          </SpeakerTradingCardFace>
        </div>

        {/* Back — talk titles are body links, not sibling headings */}
        <div
          className="absolute inset-0 flex flex-col justify-center overflow-hidden rounded-xl bg-[#0B1426] p-5 ring-1 ring-white/15"
          style={{
            backfaceVisibility: "hidden",
            transform: "rotateY(180deg)",
          }}
        >
          <p className="mb-2 text-xs font-medium tracking-wider text-white/70 uppercase">
            {talks.length > 1 ? "Talks" : "Talk"}
          </p>
          <ul className="mb-4 space-y-2">
            {talks.map((talk) => (
              <li key={talk.sessionId}>
                <Link
                  href={speakerSessionHref(eventSlug, talk.sessionId)}
                  className="line-clamp-3 text-sm font-semibold leading-snug text-white underline-offset-2 hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {talk.title}
                </Link>
                <div className="mt-1 space-y-0.5 text-xs text-white/65">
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
              className="inline-flex h-7 items-center justify-center rounded-lg border border-[#66AAFF]/40 bg-[#66AAFF]/10 px-3 text-xs font-medium text-[#66AAFF] transition-colors hover:bg-[#66AAFF]/20"
              onClick={(e) => e.stopPropagation()}
            >
              Speaker profile
            </Link>
            {primary && primarySessionHref && (
              <Link
                href={primarySessionHref}
                className="inline-flex h-7 items-center justify-center rounded-lg bg-[#307FE2] px-3 text-xs font-medium text-white transition-colors hover:bg-[#307FE2]/90"
                onClick={(e) => e.stopPropagation()}
              >
                View in Schedule
              </Link>
            )}
            <button
              type="button"
              className="inline-flex h-7 items-center justify-center rounded-lg border border-white/20 px-3 text-xs font-medium text-white/70 transition-colors hover:border-white/40 hover:text-white"
              aria-label="Show speaker portrait"
              onClick={(e) => {
                e.stopPropagation();
                setFlipped(false);
              }}
            >
              Flip back
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
