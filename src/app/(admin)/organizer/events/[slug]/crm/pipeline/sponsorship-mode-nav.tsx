/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from "next/link";

export type SponsorshipWorkspaceMode = "portfolio" | "revenue";

const MODE_LINKS: ReadonlyArray<{
  mode: SponsorshipWorkspaceMode;
  label: string;
}> = [
  { mode: "portfolio", label: "Portfolio" },
  { mode: "revenue", label: "Revenue cockpit" },
];

export default function SponsorshipModeNav({
  slug,
  activeMode,
}: {
  slug: string;
  activeMode: SponsorshipWorkspaceMode;
}) {
  const pipelinePath = `/organizer/events/${slug}/crm/pipeline`;

  return (
    <nav
      aria-label="Sponsorship workspace mode"
      className="mb-6"
      data-testid="sponsorship-mode-nav"
    >
      <div className="grid grid-cols-2 gap-2 sm:inline-grid sm:min-w-80">
        {MODE_LINKS.map(({ mode, label }) => {
          const active = mode === activeMode;
          const href =
            mode === "portfolio"
              ? pipelinePath
              : `${pipelinePath}?mode=revenue`;

          return (
            <Link
              key={mode}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-11 items-center justify-center rounded-md px-3 py-2 text-center text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 ${
                active
                  ? "bg-blue-600 text-white"
                  : "bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white"
              }`}
            >
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
