/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { type EventLandingSectionsProps } from "./_shared";

export function TracksSection(props: EventLandingSectionsProps) {
  const { tracks, tracksSectionTitle } = props;
  if (tracks.length === 0) return null;
  return (
    <section className="bg-gray-50 py-16" aria-labelledby="tracks-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2 id="tracks-heading" className="mb-12 text-3xl font-bold text-gray-900">
          {tracksSectionTitle}
        </h2>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {tracks.map((track) => (
            <div
              key={track.id}
              className="rounded-lg border border-gray-200 bg-white p-6"
            >
              <div
                className="mb-4 h-2 w-12 rounded-full"
                style={{ backgroundColor: track.color || '#3b82f6' }}
                aria-hidden="true"
              />
              <h3 className="mb-2 text-xl font-semibold text-gray-900">
                {track.name}
              </h3>
              {track.description && (
                <p className="text-gray-600">{track.description}</p>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
