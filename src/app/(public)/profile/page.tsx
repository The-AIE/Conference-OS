/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";
import { format } from "date-fns";
import { Calendar, ExternalLink } from "lucide-react";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { ProfileForm } from "./profile-form";
import { PersonAvatar } from "@/components/person-avatar";

// requireAuth() is the fail-closed gate documented in src/lib/auth.ts: it
// redirects to /setup-required when Clerk isn't configured, and to
// /sign-in when there's no session — same pattern every other role portal
// in (public)/ uses.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "My Profile",
  robots: { index: false, follow: false },
};

export default async function ProfilePage() {
  const userId = await requireAuth();
  const user = await getCurrentUser();

  const [profile, registrations] = await Promise.all([
    prisma.userProfile.upsert({
      where: { clerkUserId: userId },
      update: {},
      create: { clerkUserId: userId },
    }),
    prisma.registration.findMany({
      where: { clerkUserId: userId },
      include: { event: true },
      orderBy: { event: { startDate: "desc" } },
    }),
  ]);

  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "Your profile";

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-16 sm:px-6">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        My profile
      </p>
      <div className="mt-2 flex items-center gap-4">
        <PersonAvatar
          name={name}
          uploadedAvatarUrl={profile.avatarUrl}
          oauthAvatarUrl={user?.imageUrl}
          loading="eager"
          className="h-16 w-16 border border-gray-200 text-lg"
        />
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-gray-900">{name}</h1>
          {user?.email ? <p className="mt-1 text-gray-600">{user.email}</p> : null}
        </div>
      </div>

      <div className="mt-10">
        <ProfileForm
          initialProfile={{
            city: profile.city ?? "",
            state: profile.state ?? "",
            workplace: profile.workplace ?? "",
            jobTitle: profile.jobTitle ?? "",
            bio: profile.bio ?? "",
            avatarUrl: profile.avatarUrl ?? "",
            xHandle: profile.xHandle ?? "",
            linkedinUrl: profile.linkedinUrl ?? "",
            githubUrl: profile.githubUrl ?? "",
            youtubeUrl: profile.youtubeUrl ?? "",
            websiteUrl: profile.websiteUrl ?? "",
          }}
        />
      </div>

      <div className="mt-12">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-900">
          Past events
        </h2>
        {registrations.length === 0 ? (
          <p className="mt-3 text-sm text-gray-600">
            You haven&apos;t registered for any events yet.{" "}
            <Link href="/events" className="font-medium text-[#0055FF] hover:underline">
              Browse events
            </Link>
            .
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {registrations.map((reg) => (
              <li
                key={reg.id}
                className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 bg-gray-50 p-4"
              >
                <div>
                  <p className="font-semibold text-gray-900">{reg.event.name}</p>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-gray-500">
                    <Calendar className="h-4 w-4" />
                    {format(new Date(reg.event.startDate), "MMM d, yyyy")} –{" "}
                    {format(new Date(reg.event.endDate), "MMM d, yyyy")}
                  </p>
                </div>
                <Link
                  href={`/events/${reg.event.slug}`}
                  className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-[#0055FF] hover:underline"
                >
                  View <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
