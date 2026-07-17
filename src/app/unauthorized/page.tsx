/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Static page for requireRole()'s wrong-role redirect (src/lib/auth.ts).
// No Prisma, no shadcn/ui — must always render regardless of build state.
import Link from "next/link";

export const metadata = {
  title: "Unauthorized",
  robots: { index: false, follow: false },
};

export default function UnauthorizedPage() {
  return (
    <main className="min-h-screen flex items-center justify-center bg-neutral-950 px-4 text-neutral-100">
      <div className="max-w-md w-full text-center space-y-4">
        <h1 className="text-2xl font-semibold">Unauthorized</h1>
        <p className="text-neutral-400">
          You&apos;re signed in, but your account doesn&apos;t have access to
          this page.
        </p>
        <Link href="/" className="text-sm underline text-neutral-400">
          Go home
        </Link>
      </div>
    </main>
  );
}
