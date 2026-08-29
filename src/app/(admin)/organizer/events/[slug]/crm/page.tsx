/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { listCrmPeople } from "@/lib/crm/people-read";
import { CRM_PERSON_KINDS, CRM_ROLE_LABELS } from "@/lib/crm/local-core";
import CrmNav from "./crm-nav";

interface CrmPeoplePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string; kind?: string; cursor?: string }>;
}

export default async function CrmPeoplePage({
  params,
  searchParams,
}: CrmPeoplePageProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const q = query.q?.trim() ?? "";
  const kind = query.kind?.trim() || "all";
  const cursor = query.cursor?.trim() || undefined;
  const { people, nextCursor, pageSize, legacyFallbackSources } =
    await listCrmPeople(event.id, event.slug, { q, kind, cursor });

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">
            Local CRM — people from registrations, speakers, sponsors, vendors,
            and volunteers. No external CRM required.
          </p>
        </header>
        <CrmNav slug={event.slug} active="people" />

        <form
          method="get"
          className="mb-4 flex flex-wrap items-end gap-3"
          role="search"
        >
          <label className="flex flex-col text-sm text-gray-300">
            Search
            <input
              name="q"
              defaultValue={q}
              placeholder="Name, email, org, tag…"
              className="mt-1 w-64 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
            />
          </label>
          <label className="flex flex-col text-sm text-gray-300">
            Role
            <select
              name="kind"
              defaultValue={kind}
              className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white"
            >
              <option value="all">All roles</option>
              {CRM_PERSON_KINDS.map((k) => (
                <option key={k} value={k}>
                  {CRM_ROLE_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
          >
            Filter
          </button>
        </form>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-400">
            {people.length} on this page (page size {pageSize})
            {q ? ` matching “${q}”` : ""}
            {cursor ? " · continued" : ""}
          </p>
          <div className="flex flex-wrap gap-4">
            <Link
              href={`/organizer/events/${event.slug}/crm/collisions`}
              className="text-sm font-medium text-amber-300 hover:text-amber-200"
            >
              Review collisions
            </Link>
            <Link
              href={`/organizer/events/${event.slug}/crm/import`}
              className="text-sm font-medium text-blue-400 hover:text-blue-300"
            >
              Import prospects (CSV)
            </Link>
          </div>
        </div>

        {legacyFallbackSources.length > 0 ? (
          <div
            role="status"
            className="mb-4 rounded-md border border-amber-700 bg-amber-950/50 p-3 text-sm text-amber-200"
          >
            This page includes complete, pageable pre-contact-spine records
            from: {legacyFallbackSources.join(", ")}. The CRM contact-spine
            backfill will move them onto durable contact records without
            changing their visibility here.
          </div>
        ) : null}

        {people.length === 0 ? (
          <div className="rounded-lg border border-gray-700 bg-gray-950/60 p-8 text-center text-gray-400">
            No people yet. Contacts appear from the contact spine after
            backfill, CSV prospect import, or when someone registers, speaks,
            sponsors, vendors, or volunteers.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-800 text-gray-300">
                <tr>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Email</th>
                  <th className="px-4 py-3 font-medium">Organization</th>
                  <th className="px-4 py-3 font-medium">Roles</th>
                  <th className="px-4 py-3 font-medium">Tags</th>
                  <th className="px-4 py-3 font-medium">Open tasks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {people.map((person) => (
                  <tr
                    key={`${person.contactId ?? person.kind}-${person.id}`}
                    className="hover:bg-gray-800/60"
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={person.href}
                        className="font-medium text-blue-400 hover:text-blue-300"
                      >
                        {person.name}
                      </Link>
                      {person.isProspect ? (
                        <span className="ml-2 rounded bg-amber-900/50 px-1.5 py-0.5 text-xs text-amber-200">
                          prospect
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-gray-300">
                      {person.email ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-gray-300">
                      {person.organization ?? "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {person.roles.map((role) => (
                          <span
                            key={role}
                            className="rounded bg-gray-700 px-2 py-0.5 text-xs text-gray-200"
                          >
                            {role}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {person.tags.length === 0 ? (
                          <span className="text-gray-500">—</span>
                        ) : (
                          person.tags.map((tag) => (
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
                      {person.openTaskCount > 0 ? person.openTaskCount : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {nextCursor ? (
          <div className="mt-4">
            <Link
              href={`/organizer/events/${event.slug}/crm?${new URLSearchParams({
                ...(q ? { q } : {}),
                ...(kind && kind !== "all" ? { kind } : {}),
                cursor: nextCursor,
              }).toString()}`}
              className="text-sm font-medium text-blue-400 hover:text-blue-300"
            >
              Next page →
            </Link>
          </div>
        ) : null}
      </div>
    </div>
  );
}
