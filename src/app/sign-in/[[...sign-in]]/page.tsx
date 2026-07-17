/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";
import { SignIn } from "@clerk/nextjs";

// Mirrors the isClerkConfigured check in middleware.ts / clerk-provider-wrapper.tsx.
// /sign-in is intentionally public even when Clerk isn't configured (so the
// route itself is reachable rather than 404ing), but <SignIn /> hard-requires
// a mounted <ClerkProvider> — without real keys, ClerkProviderWrapper skips
// the provider and this would crash with "useSession can only be used
// within the <ClerkProvider />" instead of failing closed like every other
// gated page. Redirect to the same /setup-required page those pages use.
const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes("placeholder")
);

export default function SignInPage() {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40">
      {/* fallbackRedirectUrl: after sign-in with no redirect_url in the
          query string, land on the role-aware /dashboard router instead of
          the app root. Kept as a component prop (not the
          NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL env var) so the
          behavior is visible in code and needs no Vercel env changes. */}
      <SignIn fallbackRedirectUrl="/dashboard" />
    </div>
  );
}
