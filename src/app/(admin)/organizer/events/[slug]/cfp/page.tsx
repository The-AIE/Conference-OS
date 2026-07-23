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
  searchParams?: Promise<{ page?: string | string[] }>;
}

/** Bounded page size for CFP organizer list (#450). */
const CFP_PAGE_SIZE = 100;

export default async function CfpManagementPage({
  params,
  searchParams,
}: CfpManagementPageProps) {
  const { slug } = await params;
  const raw = (await searchParams) ?? {};
  const pageRaw = Number.parseInt(
    Array.isArray(raw.page) ? raw.page[0] ?? '' : raw.page ?? '',
    10
  );
  const page = Number.isSafeInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });

  if (!event) {
    notFound();
  }

  // Explicit select so the management console always receives abstract +
  // speaker fields needed by the Details panel and CSV export. Full scores
  // (including notes + reviewer id) for organizer aggregate — organizers
  // only; reviewers never see this surface.
  // #450: bounded take + offset via searchParams (never unbounded findMany).
  const [submissionTotal, submissions, reviewers] = await Promise.all([
    prisma.cfpSubmission.count({ where: { eventId: event.id } }),
    prisma.cfpSubmission.findMany({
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
        slidesUrl: true,
        videoUrl: true,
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
            reviewerClerkId: true,
            relevance: true,
            clarity: true,
            speakerCred: true,
            overall: true,
            notes: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: CFP_PAGE_SIZE,
      skip: (page - 1) * CFP_PAGE_SIZE,
    }),
    prisma.cfpReviewer.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        clerkUserId: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
  ]);
  const serializedSubmissions = submissions.map((s) => ({
    ...s,
    createdAt: s.createdAt.toISOString(),
    scores: s.scores.map((sc) => ({
      ...sc,
      createdAt: sc.createdAt.toISOString(),
      notes: sc.notes ?? null,
    })),
  }));

  const serializedReviewers = reviewers.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
  }));

  return (
    <CfpManagementClient
      slug={slug}
      eventId={event.id}
      submissions={serializedSubmissions}
      reviewers={serializedReviewers}
      readOnly={access.readOnly}
      page={page}
      pageSize={CFP_PAGE_SIZE}
      total={submissionTotal}
    />
  );
}
