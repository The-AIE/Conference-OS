/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import {
  formatTicketRefundTransferDeadline,
  substituteRefundDeadlineToken,
} from '@/lib/ticket-refund-deadline';

const BUILT_IN: Record<string, { field: string; label: string }> = {
  'terms-of-service': { field: 'termsOfService', label: 'Terms of Service' },
  'privacy-policy': { field: 'privacyPolicy', label: 'Privacy Policy' },
  'code-of-conduct': { field: 'codeOfConduct', label: 'Code of Conduct' },
  'refund-policy': { field: 'refundPolicy', label: 'Refund Policy' },
  'photo-policy': { field: 'photoPolicy', label: 'Photo Policy' },
  'accessibility-policy': { field: 'accessibilityPolicy', label: 'Accessibility Policy' },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string; policyKey: string }>;
}) {
  const { eventSlug, policyKey } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      customPolicies: {
        where: { id: policyKey, isPublished: true },
        select: { title: true },
      },
    },
  });
  const label =
    BUILT_IN[policyKey]?.label || event?.customPolicies[0]?.title || 'Policy';
  return { title: event ? `${label} | ${event.name}` : label };
}

export default async function PolicyPage({
  params,
}: {
  params: Promise<{ eventSlug: string; policyKey: string }>;
}) {
  const { eventSlug, policyKey } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: { customPolicies: true },
  });
  if (!event) notFound();

  let title: string;
  let body: string | null;

  const builtIn = BUILT_IN[policyKey];
  if (builtIn) {
    title = builtIn.label;
    body = (event as unknown as Record<string, string | null>)[builtIn.field];
  } else {
    const custom = event.customPolicies.find(
      (p) => p.id === policyKey && p.isPublished
    );
    if (!custom) notFound();
    title = custom.title;
    body = custom.body;
  }

  if (!body) notFound();

  const deadlineLabel = formatTicketRefundTransferDeadline(
    event.startDate,
    event.timezone
  );
  const resolvedBody = substituteRefundDeadlineToken(body, deadlineLabel);

  return (
    <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <Link
        href={`/events/${eventSlug}/policies`}
        className="mb-8 inline-flex items-center gap-2 text-sm font-medium text-nebula-600 hover:text-nebula-700"
      >
        <ArrowLeft className="h-4 w-4" /> All policies
      </Link>
      <h1 className="mb-2 text-3xl font-bold text-gray-900">{title}</h1>
      <p className="mb-10 text-sm text-gray-500">{event.name}</p>
      <div className="prose prose-gray max-w-none whitespace-pre-wrap text-gray-700 leading-relaxed">
        {resolvedBody}
      </div>
    </div>
  );
}
