/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export const dynamic = 'force-dynamic';

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAuthorized } from '@/lib/authz';
import { prisma } from '@/lib/db';
import {
  getHomepageSectionConfigSchema,
  parseHomepageSectionConfig,
} from '@/lib/homepage-config-schema';
import { HOMEPAGE_SECTION_TYPES, isHomepageSectionType } from '@/lib/homepage-sections';
import HomepageAddSectionForm from './homepage-add-section-form';
import HomepageOrderClient from './homepage-order-client';
import type { HomepageConfigAdminRow } from './homepage-config-admin-core';
import { HOMEPAGE_ADMIN_MAX_ROWS } from '@/lib/homepage/order-core';

export const metadata: Metadata = {
  title: 'Homepage order and visibility',
  description: 'Order and show or hide the configured public homepage sections.',
};

function SetupAlert({ message }: { message: string }) {
  return (
    <div role="alert" className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-5">
      <h2 className="font-semibold text-amber-200">Homepage sections are unavailable</h2>
      <p className="mt-2 text-sm text-amber-100/80">{message}</p>
    </div>
  );
}

function plainJson(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return null;
  }
}

export default async function HomepageOrderPage() {
  await requireAuthorized('organizer:admin', '/organizer/organization/homepage');

  let organization:
    | {
        id: string;
        name: string;
        homepageSections: Array<{
          id: string;
          key: string;
          type: string;
          orderIndex: number;
          isVisible: boolean;
          config: unknown;
          updatedAt: Date;
        }>;
      }
    | null = null;
  let loadFailed = false;

  try {
    organization = await prisma.organization.findFirst({
      select: {
        id: true,
        name: true,
        homepageSections: {
          select: {
            id: true,
            key: true,
            type: true,
            orderIndex: true,
            isVisible: true,
            config: true,
            updatedAt: true,
          },
          orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
          take: HOMEPAGE_ADMIN_MAX_ROWS + 1,
        },
      },
    });
  } catch {
    loadFailed = true;
  }

  const tooManyRows =
    organization !== null && organization.homepageSections.length > HOMEPAGE_ADMIN_MAX_ROWS;
  const hasUnsupportedType =
    organization?.homepageSections.some((row) => !isHomepageSectionType(row.type)) ?? false;

  const rows: HomepageConfigAdminRow[] =
    organization?.homepageSections
      .filter((row) => isHomepageSectionType(row.type))
      .map((row) => {
        const schema = getHomepageSectionConfigSchema(row.type);
        const normalized = schema
          ? parseHomepageSectionConfig(row.type, row.config)
          : null;
        const normalizedPlain = normalized ? plainJson(normalized) : null;
        const normalizedConfigJson = normalizedPlain
          ? JSON.stringify(normalizedPlain, null, 2)
          : null;

        return {
          ...row,
          type: row.type as HomepageConfigAdminRow['type'],
          config: normalizedPlain ?? plainJson(row.config),
          updatedAt: row.updatedAt.toISOString(),
          configEditable: schema !== null,
          acceptedConfigShape: schema?.acceptedShape ?? null,
          configJson: normalizedConfigJson ?? '{}',
          normalizedConfigJson,
        };
      }) ?? [];

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-8">
        <Link
          href="/organizer/organization"
          className="text-sm font-medium text-blue-400 hover:text-blue-300"
        >
          ← Site settings
        </Link>
        <h1 className="mt-3 text-2xl font-bold text-white">Homepage order and visibility</h1>
        <p className="mt-2 text-sm text-gray-400">
          Add, reorder, or hide public homepage sections for this Organization. Registered
          section types also expose their validated JSON configuration.
        </p>
        <Link
          href="/organizer/organization/homepage/campaign"
          className="mt-3 inline-flex text-sm font-medium text-blue-400 hover:text-blue-300"
        >
          Manage campaign phases →
        </Link>
      </header>

      {loadFailed ? (
        <SetupAlert message="The homepage section data could not be loaded. Reload after the deployment database is up to date." />
      ) : !organization ? (
        <SetupAlert message="Create the Organization in Site settings before managing its homepage." />
      ) : tooManyRows ? (
        <SetupAlert message={`This Organization has more than ${HOMEPAGE_ADMIN_MAX_ROWS} homepage sections, so this editor will not save a partial set.`} />
      ) : hasUnsupportedType ? (
        <SetupAlert message="At least one stored section type is not supported by this version. Update the application before changing the order." />
      ) : (
        <>
          {/* Remount when the set of rows changes, so a section added below shows up. */}
          <HomepageOrderClient
            key={rows.map((row) => row.id).join('|')}
            organizationId={organization.id}
            organizationName={organization.name}
            initialRows={rows}
          />
          {rows.length > 0 && rows.length < HOMEPAGE_ADMIN_MAX_ROWS ? (
            <HomepageAddSectionForm types={HOMEPAGE_SECTION_TYPES} />
          ) : null}
        </>
      )}
    </main>
  );
}
