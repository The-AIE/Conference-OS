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
import {
  buildSubjectTimeline,
  loadCrmSubjectEnrichment,
} from '@/lib/crm/subject-bundle';
import { resolveCrmSubject } from '@/lib/crm/subject';
import { CRM_PIPELINE_STAGES, CRM_ROLE_LABELS } from '@/lib/crm/local-core';
import {
  deliverableProgress,
  listDeliverablesForSubject,
} from '@/lib/crm/deliverables';
import {
  listSupportHistoryForCrmSubject,
  resolveEmailsForEventSponsor,
} from '@/lib/support/crm-history';
import {
  getContactEnrichmentView,
  resolveContactIdForSubjectEmail,
} from '@/lib/crm/enrichment';
import { readSponsorshipDealDetail } from '@/lib/crm/sponsorship-deal-detail-read';
import CrmSubjectPanel from './subject-panel';
import CrmSupportHistorySection from './support-history';
import CrmDeliverablesPanel from './deliverables-panel';
import CrmEnrichmentPanel from './enrichment-panel';
import SponsorshipDealDetail from './sponsorship-deal-detail';

type CrmSubjectSearchParams = {
  casePageSize?: string | string[];
  caseCursor?: string | string[];
  selectedCaseId?: string | string[];
  messagePageSize?: string | string[];
  messageCursor?: string | string[];
};

interface CrmSubjectPageProps {
  params: Promise<{ slug: string; kind: string; id: string }>;
  searchParams?: Promise<CrmSubjectSearchParams>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function CrmSubjectPage({
  params,
  searchParams,
}: CrmSubjectPageProps) {
  const [{ slug, kind, id }, query] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<CrmSubjectSearchParams>({}),
  ]);

  if (kind === 'EVENT_SPONSOR') {
    const casePageSize = first(query.casePageSize);
    const messagePageSize = first(query.messagePageSize);
    const workspace = await readSponsorshipDealDetail(slug, id, {
      casePageSize: casePageSize == null ? undefined : Number(casePageSize),
      caseCursor: first(query.caseCursor),
      selectedCaseId: query.selectedCaseId,
      messagePageSize:
        messagePageSize == null ? undefined : Number(messagePageSize),
      messageCursor: first(query.messageCursor),
    });
    if (!workspace) notFound();
    return <SponsorshipDealDetail workspace={workspace} />;
  }

  // Demo Mode may open this page without a Clerk admin session when the
  // event is demoMode (#1116). That is fine for the CRM UI shell, but
  // contact enrichment is derived personal data (company, title, LinkedIn)
  // and must not ride through the same auth bypass — same posture as the
  // sponsor leads page (#1250).
  const access = await requireAdminOrDemoEvent(slug);
  const demoPreview = access.mode === 'demo';

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const detail = await resolveCrmSubject(event.id, kind, id);
  if (!detail) notFound();

  const relatedEmails =
    detail.kind === 'EVENT_SPONSOR'
      ? await resolveEmailsForEventSponsor(event.id, detail.id, detail.email)
      : [detail.email];

  // #1250: resolve org-scoped CrmContact for entered-vs-enriched panel.
  // PARTNER subjects are the contact id itself; other kinds match by email.
  // Skip resolution entirely in demo mode so we never touch enrichment rows.
  const resolvedContactId =
    demoPreview
      ? null
      : detail.kind === 'PARTNER'
        ? detail.id
        : await resolveContactIdForSubjectEmail(detail.email);

  const [
    enrichment,
    timeline,
    supportHistory,
    members,
    deliverables,
    contactEnrichment,
  ] = await Promise.all([
    loadCrmSubjectEnrichment(event.id, detail.kind, detail.id),
    buildSubjectTimeline(event.id, detail.kind, detail.id, detail),
    listSupportHistoryForCrmSubject({
      eventId: event.id,
      subjectKind: detail.kind,
      subjectId: detail.id,
      emails: relatedEmails,
      limit: 25,
    }),
    prisma.eventMember.findMany({
      where: { eventId: event.id, status: 'ACTIVE', userId: { not: null } },
      select: { userId: true, email: true },
    }),
    listDeliverablesForSubject({
      eventId: event.id,
      subjectKind: detail.kind,
      subjectId: detail.id,
    }),
    // Demo visitors get no enrichment at all — do not load, do not render.
    resolvedContactId
      ? getContactEnrichmentView(resolvedContactId)
      : Promise.resolve(null),
  ]);
  const progress = deliverableProgress(deliverables);

  const memberLabels: Record<string, string> = {};
  for (const m of members) {
    if (m.userId) memberLabels[m.userId] = m.email;
  }

  const backHref =
    detail.kind === 'EVENT_SPONSOR'
      ? `/organizer/events/${event.slug}/crm/orgs`
      : `/organizer/events/${event.slug}/crm`;

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-5xl">
        <div className="mb-4">
          <Link
            href={backHref}
            className="text-sm text-blue-400 hover:text-blue-300"
          >
            ← Back to CRM
          </Link>
        </div>

        <header className="mb-6">
          <p className="text-sm text-gray-400">{event.name} · Local CRM</p>
          <h1 className="mt-1 text-3xl font-bold">{detail.name}</h1>
          <div className="mt-2 flex flex-wrap gap-2">
            {detail.roles.map((role) => (
              <span
                key={role}
                className="rounded bg-gray-700 px-2 py-0.5 text-xs text-gray-200"
              >
                {role}
              </span>
            ))}
          </div>
          <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-gray-500">Email</dt>
              <dd className="text-gray-200">{detail.email ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Organization</dt>
              <dd className="text-gray-200">{detail.organization ?? '—'}</dd>
            </div>
            {Object.entries(detail.extra)
              .filter(([, v]) => v != null && v !== '')
              .map(([key, value]) => (
                <div key={key}>
                  <dt className="text-gray-500">{key}</dt>
                  <dd className="text-gray-200">{value}</dd>
                </div>
              ))}
          </dl>
        </header>

        <div className="mb-8 space-y-6">
          {contactEnrichment ? (
            <CrmEnrichmentPanel
              slug={event.slug}
              kind={detail.kind}
              subjectId={detail.id}
              contactId={contactEnrichment.contactId}
              sideBySide={contactEnrichment.sideBySide}
              provider={contactEnrichment.enrichment?.provider ?? null}
              fetchedAt={
                contactEnrichment.enrichment?.fetchedAt
                  ? contactEnrichment.enrichment.fetchedAt.toISOString()
                  : null
              }
            />
          ) : null}
          <CrmSupportHistorySection
            slug={event.slug}
            history={supportHistory}
            memberLabels={memberLabels}
          />
          <CrmDeliverablesPanel
            slug={event.slug}
            kind={detail.kind}
            subjectId={detail.id}
            progressLabel={progress.label}
            items={deliverables.map((d) => ({
              id: d.id,
              name: d.name,
              description: d.description,
              kind: d.kind,
              status: d.status,
              dueAt: d.dueAt ? d.dueAt.toISOString() : null,
            }))}
          />
        </div>

        <CrmSubjectPanel
          slug={event.slug}
          kind={detail.kind}
          subjectId={detail.id}
          notes={enrichment.notes}
          tasks={enrichment.tasks}
          tags={enrichment.tags}
          timeline={timeline.map((item) => ({
            id: item.id,
            kind: item.kind,
            summary: item.summary,
            at: item.at.toISOString(),
            source: item.source,
          }))}
          showPipeline={detail.kind === 'EVENT_SPONSOR'}
          currentStage={
            detail.kind === 'EVENT_SPONSOR'
              ? (detail.extra.stage as string | undefined) ?? null
              : null
          }
          pipelineStages={[...CRM_PIPELINE_STAGES]}
          roleLabel={CRM_ROLE_LABELS[detail.kind]}
        />
      </div>
    </div>
  );
}
