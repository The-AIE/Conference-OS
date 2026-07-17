/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";

// Shared placeholder for the role portals (/speaker, /sponsor, /reviewer,
// /promoter) that /dashboard fans out to. Server-component-safe: no hooks,
// no client APIs. Full dashboards are intentionally NOT built yet.
interface RoleStubProps {
  role: string;
  title: string;
  description: string;
  comingSoon: string[];
  stat?: { value: number; label: string } | null;
}

export function RoleStub({
  role,
  title,
  description,
  comingSoon,
  stat,
}: RoleStubProps) {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-16 sm:px-6">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        {role} portal
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900">
        {title}
      </h1>
      <p className="mt-3 text-gray-600">{description}</p>
      {stat ? (
        <div className="mt-8 rounded-lg border border-gray-200 bg-gray-50 p-5">
          <p className="text-3xl font-bold text-gray-900">{stat.value}</p>
          <p className="mt-1 text-sm text-gray-500">{stat.label}</p>
        </div>
      ) : null}
      <div className="mt-8">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-900">
          Coming soon
        </h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-gray-600">
          {comingSoon.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
      <div className="mt-10 flex flex-wrap gap-4 text-sm">
        <Link
          href="/profile"
          className="rounded-md bg-[#0055FF] px-4 py-2 font-semibold text-white transition-colors hover:bg-[#0044CC]"
        >
          Your profile
        </Link>
        <Link
          href="/events"
          className="rounded-md border border-gray-300 px-4 py-2 font-semibold text-gray-700 transition-colors hover:bg-gray-50"
        >
          Browse events
        </Link>
      </div>
    </main>
  );
}
