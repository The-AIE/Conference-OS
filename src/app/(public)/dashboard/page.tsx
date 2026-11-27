/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth";
import { resolvePostSignInPath } from "@/lib/authz";

// Role-aware post-login landing (#420). One actor resolution reads
// publicMetadata.role — never sessionClaims, and never a second
// best-effort lookup after the gate (#1964).
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requirePageActor("/dashboard");
  // Attendee / unrecognized role → attendee default (/profile hub).
  redirect(resolvePostSignInPath(user.role));
}
