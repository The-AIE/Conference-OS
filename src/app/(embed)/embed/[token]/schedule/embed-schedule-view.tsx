/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { allTimesInZoneLabel, tzTime } from "@/lib/format-time";

export type EmbedSession = {
  id: string;
  title: string;
  description: string | null;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  sessionType: string | null;
  startTime: string;
  endTime: string;
  track: { id: string; name: string; color: string | null } | null;
  roomName: string | null;
};

/**
 * Self-contained schedule list safe to iframe (#137).
 * Minimal chrome, responsive, no site navigation.
 */
export function EmbedScheduleView({
  eventName,
  timezone,
  sessions,
  frameAncestors,
}: {
  eventName: string;
  timezone: string;
  sessions: EmbedSession[];
  frameAncestors: string;
}) {
  const byDay = new Map<string, EmbedSession[]>();
  for (const session of sessions) {
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(session.startTime));
    const list = byDay.get(day) ?? [];
    list.push(session);
    byDay.set(day, list);
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
      <meta httpEquiv="Content-Security-Policy" content={frameAncestors} />
      <header className="mb-6 border-b border-slate-800 pb-4">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
          Schedule
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-white">
          {eventName}
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Times in {allTimesInZoneLabel(timezone)}
        </p>
      </header>

      {sessions.length === 0 ? (
        <p className="text-sm text-slate-400">No published sessions yet.</p>
      ) : (
        <div className="space-y-8">
          {Array.from(byDay.entries()).map(([day, daySessions]) => (
            <section key={day} aria-labelledby={`day-${day}`}>
              <h2
                id={`day-${day}`}
                className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-300"
              >
                {day}
              </h2>
              <ul className="space-y-3">
                {daySessions.map((session) => (
                  <li
                    key={session.id}
                    className="rounded-lg border border-slate-800 bg-slate-900/60 p-4"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <time className="text-sm font-medium text-sky-300">
                        {tzTime(session.startTime, timezone)}
                        {" – "}
                        {tzTime(session.endTime, timezone)}
                      </time>
                      {session.track ? (
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-medium text-white"
                          style={{
                            backgroundColor: session.track.color || "#334155",
                          }}
                        >
                          {session.track.name}
                        </span>
                      ) : null}
                      {session.roomName ? (
                        <span className="text-xs text-slate-500">
                          {session.roomName}
                        </span>
                      ) : null}
                    </div>
                    <h3 className="mt-1 text-base font-semibold text-white">
                      {session.title}
                    </h3>
                    {session.speakerName ? (
                      <p className="mt-1 text-sm text-slate-300">
                        {session.speakerName}
                        {session.speakerTitle || session.speakerCompany
                          ? ` · ${[session.speakerTitle, session.speakerCompany]
                              .filter(Boolean)
                              .join(", ")}`
                          : null}
                      </p>
                    ) : null}
                    {session.description ? (
                      <p className="mt-2 line-clamp-3 text-sm text-slate-400">
                        {session.description}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
