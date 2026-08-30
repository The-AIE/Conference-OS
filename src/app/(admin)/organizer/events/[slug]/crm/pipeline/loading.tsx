/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export default function SponsorshipWorkspaceLoading() {
  return (
    <div className="min-h-screen bg-gray-900 p-4 text-white sm:p-6">
      <div
        className="mx-auto max-w-7xl animate-pulse"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <span className="sr-only">Loading sponsorship workspace</span>
        <div className="h-9 w-3/4 max-w-md rounded bg-gray-800" />
        <div className="mt-3 h-4 w-full max-w-xl rounded bg-gray-800" />
        <div className="mt-8 grid grid-cols-2 gap-2 sm:max-w-80">
          <div className="h-11 rounded bg-gray-800" />
          <div className="h-11 rounded bg-gray-800" />
        </div>
        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div
              key={index}
              className="h-24 rounded-lg border border-gray-800 bg-gray-950/40"
            />
          ))}
        </div>
        <div className="mt-6 space-y-3">
          <div className="h-28 rounded-lg border border-gray-800 bg-gray-950/40" />
          <div className="h-28 rounded-lg border border-gray-800 bg-gray-950/40" />
        </div>
      </div>
    </div>
  );
}
