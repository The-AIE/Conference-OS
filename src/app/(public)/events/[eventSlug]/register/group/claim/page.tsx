/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { TokenFlowState } from "@/components/token-flow-state";

export const dynamic = "force-dynamic";

/**
 * Bare group claim entry. Accepts `?token=` as an alias for the path-token
 * form used in emails; otherwise shows a helper instead of a site 404 (#384).
 */
export default async function GroupClaimIndexPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { eventSlug } = await params;
  const { token } = await searchParams;
  const trimmed = token?.trim();

  if (trimmed) {
    redirect(
      `/events/${encodeURIComponent(eventSlug)}/register/group/claim/${encodeURIComponent(trimmed)}`
    );
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });

  return (
    <TokenFlowState
      tone="missing"
      title="Open the full link from your email"
      message="This group seat claim page needs the secure token from your invitation email. Use the complete link in that message — copying only part of the URL will not work."
      eventSlug={event?.slug ?? eventSlug}
      eventName={event?.name}
    />
  );
}
