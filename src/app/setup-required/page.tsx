/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Static, data-free, nav-free page. Rendered by src/middleware.ts + the
// requireAuth/requireRole/requireAdmin fail-closed gates (src/lib/auth.ts)
// whenever Clerk isn't configured with real keys. Deliberately does not
// import Prisma, shadcn/ui, or any layout that might itself depend on
// configuration — this page must always render.
export const metadata = {
  title: "Setup required",
  robots: { index: false, follow: false },
};

export default function SetupRequiredPage() {
  return (
    <main className="min-h-screen flex items-center justify-center bg-neutral-950 px-4 text-neutral-100">
      <div className="max-w-md w-full text-center space-y-4">
        <h1 className="text-2xl font-semibold">Setup required</h1>
        <p className="text-neutral-400">
          This deployment doesn&apos;t have authentication configured yet.
          Admin and account pages are unavailable until real Clerk keys are
          set in the environment.
        </p>
        <p className="text-sm text-neutral-500">
          If you&apos;re the operator: set <code>CLERK_SECRET_KEY</code> and{" "}
          <code>NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code>, then redeploy. See{" "}
          <code>docs/runbooks/production-setup.md</code>.
        </p>
      </div>
    </main>
  );
}
