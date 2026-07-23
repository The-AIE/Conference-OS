"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { format } from "date-fns";

type SessionWithReviews = {
  id: string;
  title: string;
  description: string | null;
  speakerName: string | null;
  speakerPhoto: string | null;
  startTime: Date;
  endTime: Date;
  sessionType: string;
  recordingUrl: string | null;
  slidesUrl: string | null;
  /** #166: only set for organizer-published recaps on the public page. */
  recapSummary: string | null;
  recapPublished: boolean;
  track: { name: string; color: string | null } | null;
  room: { name: string } | null;
  reviews: {
    id: string;
    rating: number;
    comment: string | null;
    attendeeName: string | null;
    isHighlighted: boolean;
  }[];
  /** #167 organizer-published pull quotes with OG card URLs. */
  pullQuotes?: {
    id: string;
    quoteText: string;
    speakerName: string | null;
    cardImageUrl: string;
  }[];
};

function VideoEmbed({ url, platform }: { url: string; platform: string | null }) {
  if (platform === "youtube" || url.includes("youtube.com") || url.includes("youtu.be")) {
    // Extract video ID
    let videoId = "";
    if (url.includes("youtu.be/")) {
      videoId = url.split("youtu.be/")[1]?.split("?")[0] || "";
    } else {
      const match = url.match(/[?&]v=([^&]+)/);
      videoId = match?.[1] || "";
    }
    if (!videoId) return <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">Watch Video</a>;

    return (
      <div className="aspect-video rounded-lg overflow-hidden">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${videoId}`}
          className="w-full h-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          title="Video"
        />
      </div>
    );
  }

  if (platform === "vimeo" || url.includes("vimeo.com")) {
    const match = url.match(/vimeo\.com\/(\d+)/);
    const videoId = match?.[1];
    if (!videoId) return <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">Watch Video</a>;

    return (
      <div className="aspect-video rounded-lg overflow-hidden">
        <iframe
          src={`https://player.vimeo.com/video/${videoId}?dnt=1`}
          className="w-full h-full"
          allow="autoplay; fullscreen; picture-in-picture"
          allowFullScreen
          title="Video"
        />
      </div>
    );
  }

  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 underline">
      Watch Video
    </a>
  );
}

function StarRating({ rating }: { rating: number }) {
  return (
    <span className="text-amber-500 text-sm">
      {"\u2605".repeat(Math.round(rating))}{"\u2606".repeat(5 - Math.round(rating))}
      <span className="text-muted-foreground ml-1">({rating.toFixed(1)})</span>
    </span>
  );
}

export function RecapClient({
  event,
  sessions,
  highlightsOnly,
}: {
  event: { id: string; name: string; slug: string; startDate: Date; endDate: Date; bannerUrl: string | null };
  sessions: SessionWithReviews[];
  highlightsOnly: boolean;
}) {
  const router = useRouter();
  const [expandedSession, setExpandedSession] = useState<string | null>(null);

  const avgRating = (reviews: { rating: number }[]) =>
    reviews.length > 0
      ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length
      : 0;

  // Group by date
  const byDate = sessions.reduce<Record<string, SessionWithReviews[]>>((acc, s) => {
    const date = format(new Date(s.startTime), "yyyy-MM-dd");
    if (!acc[date]) acc[date] = [];
    acc[date].push(s);
    return acc;
  }, {});

  return (
    <div className="container mx-auto px-4 py-8 max-w-5xl">
      <div className="text-center mb-8">
        <h1 className="text-2xl md:text-3xl font-bold">{event.name} — Event Recap</h1>
        <p className="text-muted-foreground mt-2">
          {format(new Date(event.startDate), "MMMM d")} — {format(new Date(event.endDate), "MMMM d, yyyy")}
        </p>
        <div className="flex flex-wrap justify-center gap-3 mt-4">
          <button
            onClick={() => router.push(`/events/${event.slug}/recap`)}
            className={`px-4 py-2.5 rounded-md text-sm border min-h-[40px] ${
              !highlightsOnly ? "bg-primary text-primary-foreground" : "bg-background"
            }`}
          >
            Full Recap
          </button>
          <button
            onClick={() => router.push(`/events/${event.slug}/recap?highlights=true`)}
            className={`px-4 py-2.5 rounded-md text-sm border min-h-[40px] ${
              highlightsOnly ? "bg-primary text-primary-foreground" : "bg-background"
            }`}
          >
            Highlights Only
          </button>
        </div>
      </div>

      {Object.entries(byDate).map(([date, daySessions]) => (
        <div key={date} className="mb-10">
          <h2 className="text-xl font-semibold mb-4 border-b pb-2">
            {format(new Date(date), "EEEE, MMMM d")}
          </h2>
          <div className="space-y-4">
            {daySessions.map((session) => {
              const avg = avgRating(session.reviews);
              const isExpanded = expandedSession === session.id;
              const videoUrl = session.recordingUrl;

              return (
                <Card key={session.id} className={session.reviews.some(r => r.isHighlighted) ? "border-amber-300 shadow-amber-100 shadow-sm" : ""}>
                  <CardHeader
                    className="cursor-pointer"
                    onClick={() => setExpandedSession(isExpanded ? null : session.id)}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                      <div className="min-w-0">
                        <CardTitle className="text-base">{session.title}</CardTitle>
                        <div className="flex flex-wrap items-center gap-2 sm:gap-3 mt-1 text-sm text-muted-foreground">
                          {session.speakerName && <span>{session.speakerName}</span>}
                          <span>
                            {format(new Date(session.startTime), "h:mm a")} — {format(new Date(session.endTime), "h:mm a")}
                          </span>
                          {session.track && (
                            <span
                              className="px-2 py-0.5 rounded-full text-xs"
                              style={{
                                backgroundColor: session.track.color ? `${session.track.color}20` : "#e5e7eb",
                                color: session.track.color || "#6b7280",
                              }}
                            >
                              {session.track.name}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {avg > 0 && <StarRating rating={avg} />}
                        {videoUrl && (
                          <span className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded">
                            Video
                          </span>
                        )}
                        <span className="text-muted-foreground">{isExpanded ? "\u25B2" : "\u25BC"}</span>
                      </div>
                    </div>
                  </CardHeader>

                  {isExpanded && (
                    <CardContent className="space-y-4">
                      {session.recapPublished && session.recapSummary ? (
                        <div className="rounded-lg border border-primary/20 bg-primary/5 p-4">
                          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">
                            Session recap
                          </p>
                          <p className="text-sm leading-relaxed text-foreground">
                            {session.recapSummary}
                          </p>
                        </div>
                      ) : (
                        session.description && (
                          <p className="text-sm text-muted-foreground">
                            {session.description}
                          </p>
                        )
                      )}

                      {videoUrl && (
                        <VideoEmbed
                          url={videoUrl}
                          platform={null}
                        />
                      )}

                      {session.slidesUrl && (
                        <a
                          href={session.slidesUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-sm text-blue-600 underline"
                        >
                          View Slides
                        </a>
                      )}

                      {session.pullQuotes && session.pullQuotes.length > 0 && (
                        <div className="space-y-3 mt-2">
                          <h4 className="text-sm font-medium">Pull quotes</h4>
                          <div className="grid gap-3 sm:grid-cols-2">
                            {session.pullQuotes.map((pq) => (
                              <figure
                                key={pq.id}
                                className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={pq.cardImageUrl}
                                  alt={`Quote from ${pq.speakerName || session.speakerName || "speaker"}`}
                                  className="w-full"
                                  style={{ aspectRatio: "1200/630", objectFit: "cover" }}
                                />
                                <figcaption className="px-3 py-2 text-xs text-muted-foreground">
                                  <a
                                    href={pq.cardImageUrl}
                                    download
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-medium text-blue-600 underline"
                                  >
                                    Download card
                                  </a>
                                </figcaption>
                              </figure>
                            ))}
                          </div>
                        </div>
                      )}

                      {session.reviews.length > 0 && (
                        <div className="space-y-2 mt-4">
                          <h4 className="text-sm font-medium">Reviews ({session.reviews.length})</h4>
                          {session.reviews.map((review) => (
                            <div
                              key={review.id}
                              className={`p-3 rounded-md text-sm ${
                                review.isHighlighted
                                  ? "bg-amber-50 border border-amber-200"
                                  : "bg-muted/50"
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                <span className="text-amber-500">
                                  {"\u2605".repeat(review.rating)}{"\u2606".repeat(5 - review.rating)}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  — {review.attendeeName || "Anonymous"}
                                </span>
                                {review.isHighlighted && (
                                  <span className="text-xs bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">
                                    Highlight
                                  </span>
                                )}
                              </div>
                              {review.comment && <p className="mt-1">{review.comment}</p>}
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      ))}

      {sessions.length === 0 && (
        <div className="text-center py-16 text-muted-foreground">
          <p className="text-lg">No sessions to show{highlightsOnly ? " for highlights" : ""}.</p>
          {highlightsOnly && (
            <button
              onClick={() => router.push(`/events/${event.slug}/recap`)}
              className="mt-4 text-blue-600 underline"
            >
              View full recap instead
            </button>
          )}
        </div>
      )}
    </div>
  );
}
