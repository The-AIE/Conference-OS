/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { FileText } from 'lucide-react';

const BUILT_IN: { key: string; field: string; label: string }[] = [
  { key: 'terms-of-service', field: 'termsOfService', label: 'Terms of Service' },
  { key: 'privacy-policy', field: 'privacyPolicy', label: 'Privacy Policy' },
  { key: 'code-of-conduct', field: 'codeOfConduct', label: 'Code of Conduct' },
  { key: 'refund-policy', field: 'refundPolicy', label: 'Refund Policy' },
  { key: 'photo-policy', field: 'photoPolicy', label: 'Photo Policy' },
  { key: 'accessibility-policy', field: 'accessibilityPolicy', label: 'Accessibility Policy' },
];

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return { title: event ? `Policies | ${event.name}` : 'Policies' };
}

export default async function PoliciesIndexPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      customPolicies: {
        where: { isPublished: true },
        orderBy: { displayOrder: 'asc' },
      },
    },
  });
  if (!event) notFound();

  const builtIn = BUILT_IN.filter(
    (p) => (event as unknown as Record<string, string | null>)[p.field]
  );

  return (
    <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <h1 className="mb-2 text-3xl font-bold text-gray-900">Event Policies</h1>
      <p className="mb-10 text-gray-600">{event.name}</p>

      {builtIn.length === 0 && event.customPolicies.length === 0 ? (
        <p className="text-gray-500">No policies have been published for this event yet.</p>
      ) : (
        <ul className="space-y-3">
          {builtIn.map((p) => (
            <li key={p.key}>
              <Link
                href={`/events/${eventSlug}/policies/${p.key}`}
                className="flex items-center gap-3 rounded-lg border border-gray-200 p-4 transition-colors hover:border-nebula-300 hover:bg-nebula-50"
              >
                <FileText className="h-5 w-5 text-nebula-600" />
                <span className="font-medium text-gray-900">{p.label}</span>
              </Link>
            </li>
          ))}
          {event.customPolicies.map((p) => (
            <li key={p.id}>
              <Link
                href={`/events/${eventSlug}/policies/${p.id}`}
                className="flex items-center gap-3 rounded-lg border border-gray-200 p-4 transition-colors hover:border-nebula-300 hover:bg-nebula-50"
              >
                <FileText className="h-5 w-5 text-nebula-600" />
                <span className="font-medium text-gray-900">{p.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
