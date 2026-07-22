/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import CfpManagementClient from './cfp-management-client';

interface CfpManagementPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function CfpManagementPage({
  params,
}: CfpManagementPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });

  if (!event) {
    notFound();
  }

  // Explicit select so the management console always receives abstract +
  // speaker fields needed by the Details panel and CSV export.
  const submissions = await prisma.cfpSubmission.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      bio: true,
      organization: true,
      jobTitle: true,
      linkedinUrl: true,
      xHandle: true,
      websiteUrl: true,
      talkTitle: true,
      talkAbstract: true,
      talkFormat: true,
      talkLevel: true,
      trackPreference: true,
      speakerNotes: true,
      travelNeeds: true,
      travelDetails: true,
      avNeeds: true,
      shirtSize: true,
      status: true,
      createdAt: true,
      scores: {
        select: {
          id: true,
          relevance: true,
          clarity: true,
          speakerCred: true,
          overall: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return <CfpManagementClient slug={slug} submissions={submissions}/>;
}
