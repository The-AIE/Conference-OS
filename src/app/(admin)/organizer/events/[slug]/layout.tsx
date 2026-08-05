/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { prisma } from '@/lib/db';
import { DemoRoleSelector } from '@/components/demo-discovery';
import { requireEventWorkspaceAccess } from '@/lib/event-member';
import EventWorkspaceShell from './event-workspace-shell';

interface EventLayoutProps {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}

/**
 * Event-scoped admin chrome (#274): server layout loads the event name so the
 * sidebar can label the workspace and offer a back path to sitewide Events.
 * Nav tabs remain auto-discovered via organizer/_nav ( #254 / #306 ).
 *
 * Auth (#446): global admin / demoMode (existing) OR EventMember. Pure
 * REVIEWER members are redirected off non-CFP organizer paths to /reviewer.
 * Child pages still use requireAdminOrDemoEvent (admin|demo only) — the shell
 * hides unreachable member nav so tabs never dead-end. Reviewer scoring is
 * the public /reviewer portal (getEventCfpReviewerAccess), not organizer CFP.
 * Mutations stay requireAdmin (or action-specific gates) on server actions.
 */
export default async function EventLayout({ children, params }: EventLayoutProps) {
  const { slug } = await params;

  // Best-effort pathname for pure-REVIEWER path checks (middleware may set
  // x-pathname / x-url; fall back to empty → layout allows, client shell
  // re-checks non-CFP paths and redirects to /reviewer).
  let pathname = '';
  try {
    const h = await headers();
    const fromHeader =
      h.get('x-pathname') ||
      h.get('x-matched-path') ||
      h.get('x-invoke-path') ||
      '';
    if (fromHeader.startsWith('/')) {
      pathname = fromHeader;
    } else {
      const full = h.get('x-url') || h.get('next-url') || '';
      if (full.startsWith('http')) {
        pathname = new URL(full).pathname;
      } else if (full.startsWith('/')) {
        pathname = full;
      }
    }
  } catch {
    pathname = '';
  }

  const access = await requireEventWorkspaceAccess(slug, pathname);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { name: true, slug: true, demoMode: true, eventType: true },
  });

  const eventSlug = event?.slug ?? slug;

  return (
    <>
      {/* Demo banner on demoMode event backend pages (#1067).
          Key off demoMode alone — not access.mode === 'demo' — so admins
          and EventMembers also see the bar. shouldSuppressSitewideDemoBar
          already assumes this layout renders DemoRoleSelector here. */}
      {event?.demoMode === true && (
        <DemoRoleSelector eventSlug={eventSlug} />
      )}
      <EventWorkspaceShell
        eventName={event?.name ?? slug}
        eventSlug={eventSlug}
        eventType={event?.eventType ?? 'CONFERENCE'}
        readOnly={access.readOnly}
        workspaceMode={access.mode}
        eventMemberRole={access.eventMemberRole}
        reviewerOnly={access.reviewerOnly}
      >
        {children}
      </EventWorkspaceShell>
    </>
  );
}
