/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { TokenFlowState } from "@/components/token-flow-state";
import { buildSignInUrl } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";

/**
 * Bare transfer entry. Accepts `?token=` and preserves it through optional
 * sign-in via redirect_url on the path form (#384, #386).
 */
export default async function TransferIndexPage({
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
      `/events/${encodeURIComponent(eventSlug)}/register/transfer/${encodeURIComponent(trimmed)}`
    );
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });
  const path = `/events/${eventSlug}/register/transfer`;

  return (
    <TokenFlowState
      tone="missing"
      title="Open the full transfer link from your email"
      message="Ticket transfers use a one-time secure link. Open the complete link from your email to continue — this page alone cannot start a transfer."
      eventSlug={event?.slug ?? eventSlug}
      eventName={event?.name}
      signInHref={buildSignInUrl(path)}
    />
  );
}
