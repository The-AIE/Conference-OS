/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listCrmOrgs } from '@/lib/crm/pipeline-read';
import { countOpenSupportCasesForOrgs } from '@/lib/support/crm-history';
import CrmNav from '../crm-nav';

interface CrmOrgsPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string }>;
}

export default async function CrmOrgsPage({
  params,
  searchParams,
}: CrmOrgsPageProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const q = query.q?.trim() ?? '';
  const orgs = await listCrmOrgs(event.id, event.slug, { q });

  const { counts: openCasesByOrg, truncated: openCasesTruncated } =
    await countOpenSupportCasesForOrgs(
      event.id,
      orgs.map((o) => ({ id: o.id, contactEmail: o.contactEmail })),
    );

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">
            Organizations — sponsor companies and deals from existing sponsor
            records.
          </p>
        </header>
        <CrmNav slug={event.slug} active="orgs" />

        <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
          <label className="flex flex-col text-sm text-gray-300">
            Search
            <input
              name="q"
              defaultValue={q}
              placeholder="Company, contact, tier, tag…"
              className="mt-1 w-64 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
            />
          </label>
          <button
            type="submit"
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            Filter
          </button>
        </form>

        <p className="mb-3 text-sm text-gray-400">{orgs.length} organizations</p>

        {orgs.length === 0 ? (
          <div className="rounded-lg border border-gray-700 bg-gray-950/60 p-8 text-center text-gray-400">
            No sponsor organizations yet. Add sponsors under the Sponsors tab;
            they appear here automatically.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-800 text-gray-300">
                <tr>
                  <th className="px-4 py-3 font-medium">Company</th>
                  <th className="px-4 py-3 font-medium">Contact</th>
                  <th className="px-4 py-3 font-medium">Tier</th>
                  <th className="px-4 py-3 font-medium">Stage</th>
                  <th className="px-4 py-3 font-medium">Tags</th>
                  <th className="px-4 py-3 font-medium">Open tasks</th>
                  <th className="px-4 py-3 font-medium">Open cases</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {orgs.map((org) => {
                  const openCases = openCasesByOrg.get(org.id) ?? 0;
                  const openLabel =
                    openCases > 0 && openCasesTruncated
                      ? `${openCases}+`
                      : String(openCases);
                  return (
                  <tr key={org.id} className="hover:bg-gray-800/60">
                    <td className="px-4 py-3">
                      <Link
                        href={org.href}
                        className="font-medium text-blue-400 hover:text-blue-300"
                      >
                        {org.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-gray-300">
                      <div>{org.contactName ?? '—'}</div>
                      <div className="text-xs text-gray-500">
                        {org.contactEmail ?? ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-gray-300">{org.tierName}</td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          org.stage === 'PAID'
                            ? 'rounded bg-emerald-900/50 px-2 py-0.5 text-xs text-emerald-200'
                            : org.stage === 'COMMITTED'
                              ? 'rounded bg-amber-900/50 px-2 py-0.5 text-xs text-amber-200'
                              : 'rounded bg-gray-700 px-2 py-0.5 text-xs text-gray-200'
                        }
                      >
                        {org.stage}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {org.tags.length === 0 ? (
                          <span className="text-gray-500">—</span>
                        ) : (
                          org.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-indigo-900/60 px-2 py-0.5 text-xs text-indigo-200"
                            >
                              {tag}
                            </span>
                          ))
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-gray-300">
                      {org.openTaskCount > 0 ? org.openTaskCount : '—'}
                    </td>
                    <td className="px-4 py-3">
                      {openCases > 0 ? (
                        <Link
                          href={org.href}
                          className="rounded bg-emerald-900/50 px-2 py-0.5 text-xs font-medium text-emerald-200 hover:bg-emerald-800/60"
                          title={
                            openCasesTruncated
                              ? 'Open support cases (lower bound; scan capped)'
                              : 'Open support cases (see Support history on profile)'
                          }
                        >
                          {openLabel}
                        </Link>
                      ) : (
                        <span className="text-gray-500">—</span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
