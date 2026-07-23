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
 * Bare verify entry. Forwards `?token=` to the email verify page; otherwise
 * a friendly helper (never a bare /sign-in bounce) (#384, #386).
 */
export default async function VerifyIndexPage({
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
      `/events/${encodeURIComponent(eventSlug)}/verify/email?token=${encodeURIComponent(trimmed)}`
    );
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });
  const path = `/events/${eventSlug}/verify`;

  return (
    <TokenFlowState
      tone="missing"
      title="Open the verification link from your email"
      message="Email verification needs the secure token from your confirmation message. Use the full link in that email to continue."
      eventSlug={event?.slug ?? eventSlug}
      eventName={event?.name}
      signInHref={buildSignInUrl(path)}
    />
  );
}
