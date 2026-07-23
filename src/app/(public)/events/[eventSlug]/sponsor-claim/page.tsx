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

export const metadata = {
  title: "Claim complimentary pass",
  robots: { index: false, follow: false },
};

/**
 * Bare sponsor-claim entry. Accepts `?token=` alias; otherwise a friendly
 * helper instead of sign-in bounce or hard 404 (#384).
 */
export default async function SponsorClaimIndexPage({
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
      `/events/${encodeURIComponent(eventSlug)}/sponsor-claim/${encodeURIComponent(trimmed)}`
    );
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });
  const path = `/events/${eventSlug}/sponsor-claim`;

  return (
    <TokenFlowState
      tone="missing"
      title="Open the full claim link from your email"
      message="Complimentary sponsor passes use a secure one-time link. Use the complete link from your invitation email to claim your pass."
      eventSlug={event?.slug ?? eventSlug}
      eventName={event?.name}
      signInHref={buildSignInUrl(path)}
    />
  );
}
