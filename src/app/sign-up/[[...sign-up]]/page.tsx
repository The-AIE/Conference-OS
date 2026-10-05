/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { redirect } from "next/navigation";
import { SignUp } from "@clerk/nextjs";

// See src/app/sign-in/[[...sign-in]]/page.tsx for why this guard exists.
const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes("placeholder")
);

export default function SignUpPage() {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40">
      {/* See sign-in: new accounts also land on the role-aware /dashboard. */}
      <SignUp fallbackRedirectUrl="/dashboard" />
    </div>
  );
}
