/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth";
import { resolvePostSignInPath } from "@/lib/authz";

// Resolve the post-login destination from the actor's publicMetadata.role once. Do not use
// sessionClaims or a second best-effort identity lookup after the gate.
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requirePageActor("/dashboard");
  // Attendee / unrecognized role → attendee default (/profile hub).
  redirect(resolvePostSignInPath(user.role));
}
