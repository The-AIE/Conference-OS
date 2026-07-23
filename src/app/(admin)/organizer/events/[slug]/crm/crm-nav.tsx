/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';

const TABS = [
  { key: 'people', label: 'People', suffix: '' },
  { key: 'orgs', label: 'Organizations', suffix: '/orgs' },
  { key: 'pipeline', label: 'Pipeline', suffix: '/pipeline' },
] as const;

export default function CrmNav({
  slug,
  active,
}: {
  slug: string;
  active: (typeof TABS)[number]['key'];
}) {
  const base = `/organizer/events/${slug}/crm`;
  return (
    <nav
      className="mb-6 flex flex-wrap gap-2 border-b border-gray-700 pb-3"
      aria-label="CRM sections"
    >
      {TABS.map((tab) => {
        const href = `${base}${tab.suffix}`;
        const isActive = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={href}
            className={
              isActive
                ? 'rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white'
                : 'rounded-md px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-800 hover:text-white'
            }
            aria-current={isActive ? 'page' : undefined}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
