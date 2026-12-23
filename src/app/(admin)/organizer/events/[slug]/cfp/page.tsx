/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { scoresExcludingRecusedReviewers } from '@/lib/cfp-recusal';
import { DEFAULT_CFP_COMMUNICATION_SETTINGS } from '@/lib/cfp-templates';
import { parseCfpCoPresenters } from '@/lib/cfp-validation';
import CfpManagementClient from './cfp-management-client';

interface CfpManagementPageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams?: Promise<{ page?: string | string[] }>;
}

/** Bound each organizer CFP page to keep submission queries and payloads manageable. */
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

  // Select the abstract and speaker fields needed by Details and CSV export, plus full scores for
  // organizer-only aggregates. Bound the query with the requested offset and page size; reviewer
  // identities and notes must not reach reviewer-facing pages.
  const [submissionTotal, submissions, reviewers, communicationSettings] = await Promise.all([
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
        coPresentersJson: true,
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
        recusals: {
          select: {
            id: true,
            reviewerClerkId: true,
            reason: true,
            recusedAt: true,
            clearedAt: true,
          },
          orderBy: { recusedAt: 'desc' },
        },
        organizerNotes: {
          select: {
            id: true,
            authorClerkId: true,
            authorName: true,
            stage: true,
            body: true,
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
    prisma.cfpCommunicationSettings.findUnique({
      where: { eventId: event.id },
      select: {
        receivedSubject: true,
        receivedBody: true,
        acceptedSubject: true,
        acceptedBody: true,
        declinedSubject: true,
        declinedBody: true,
        reviewWindowText: true,
        decisionDateText: true,
        acceptedNextStepsText: true,
      },
    }),
  ]);
  const serializedSubmissions = submissions.map((s) => {
    const active = s.recusals.filter((r) => r.clearedAt == null);
    const aggregateScores = scoresExcludingRecusedReviewers(
      s.scores,
      s.recusals
    );
    return {
      id: s.id,
      firstName: s.firstName,
      lastName: s.lastName,
      email: s.email,
      bio: s.bio,
      organization: s.organization,
      jobTitle: s.jobTitle,
      linkedinUrl: s.linkedinUrl,
      xHandle: s.xHandle,
      websiteUrl: s.websiteUrl,
      talkTitle: s.talkTitle,
      talkAbstract: s.talkAbstract,
      talkFormat: s.talkFormat,
      talkLevel: s.talkLevel,
      trackPreference: s.trackPreference,
      slidesUrl: s.slidesUrl,
      videoUrl: s.videoUrl,
      speakerNotes: s.speakerNotes,
      coPresenters: parseCfpCoPresenters(s.coPresentersJson),
      travelNeeds: s.travelNeeds,
      travelDetails: s.travelDetails,
      avNeeds: s.avNeeds,
      shirtSize: s.shirtSize,
      status: s.status,
      createdAt: s.createdAt.toISOString(),
      // Organizer aggregates exclude recused reviewers' scores.
      scores: aggregateScores.map((sc) => ({
        ...sc,
        createdAt: sc.createdAt.toISOString(),
        notes: sc.notes ?? null,
      })),
      recusals: active.map((r) => ({
        id: r.id,
        reviewerClerkId: r.reviewerClerkId,
        reason: r.reason ?? null,
        recusedAt: r.recusedAt.toISOString(),
      })),
      organizerNotes: s.organizerNotes.map((note) => ({
        ...note,
        createdAt: note.createdAt.toISOString(),
      })),
    };
  });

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
      communicationSettings={
        communicationSettings ?? DEFAULT_CFP_COMMUNICATION_SETTINGS
      }
      readOnly={access.readOnly}
      page={page}
      pageSize={CFP_PAGE_SIZE}
      total={submissionTotal}
    />
  );
}
