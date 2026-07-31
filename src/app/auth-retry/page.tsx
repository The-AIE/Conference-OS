/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Static page for a transient Clerk API failure that survived a genuine
// retry (#920) — deliberately distinct from /unauthorized. A visitor here
// is NOT confirmed to lack access; Clerk's backend API just could not be
// reached in time. Telling them "unauthorized" would be actively
// misleading (a legitimate admin would think they lost access they still
// have). No Prisma, no shadcn/ui — must always render regardless of build
// state, same constraint as /unauthorized and /setup-required.
import Link from "next/link";
import { normalizeReturnPath } from "@/lib/auth-redirect";

export const metadata = {
  title: "Temporary hiccup",
  robots: { index: false, follow: false },
};

export default async function AuthRetryPage({
  searchParams,
}: {
  searchParams: Promise<{ returnPath?: string }>;
}) {
  const params = await searchParams;
  const safeReturnPath = normalizeReturnPath(params.returnPath) || "/";

  return (
    <main className="min-h-screen flex items-center justify-center bg-neutral-950 px-4 text-neutral-100">
      <div className="max-w-md w-full text-center space-y-4">
        <h1 className="text-2xl font-semibold">Temporary hiccup</h1>
        <p className="text-neutral-400">
          We couldn&apos;t confirm your access just now — this is usually a
          brief hiccup talking to our sign-in provider, not a change to your
          account. Please try again.
        </p>
        <Link
          href={safeReturnPath}
          className="inline-block rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900"
        >
          Try again
        </Link>
        <div>
          <Link href="/" className="text-sm underline text-neutral-400">
            Go home
          </Link>
        </div>
      </div>
    </main>
  );
}
