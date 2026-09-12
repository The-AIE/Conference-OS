/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import Link from "next/link";
import { format } from "date-fns";
import { Award, Calendar, ExternalLink, Sparkles, Ticket } from "lucide-react";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { listUserBadges, tryAwardEligibleBadges } from "@/lib/badges";
import { prisma } from "@/lib/db";
import { karmaScore, listActiveKarmaActivities } from "@/lib/karma";
import { listSignupKarmaActivities } from "@/lib/karma-signup";
import { getReferralStats } from "@/lib/referral";
import { KarmaDefinitions } from "@/components/karma-definitions";
import { ProfileKarmaGrow } from "@/components/profile-karma-grow";
import { claimImportedRegistrationsForCurrentUser } from "@/lib/registration-claim";
import {
  claimCfpSubmissionsForCurrentUser,
  listProfileCfpSubmissions,
} from "@/lib/cfp-submission-claim";
import { actorVerifiedEmails } from "@/lib/identity/verified-emails";
import { linkSpeakerRecordsForCurrentUser } from "@/lib/speaker-account-link";
import { summarizeProfileFoundRecords } from "@/lib/profile-found-records";
import { ProfileFoundRecordsSection } from "../found-records-section";
import {
  getProfilePortalSections,
  type ProfileRoleSection,
} from "@/lib/profile-role-sections";
import { ClerkAccountSection } from "../clerk-account-section";
import { ProfileForm } from "../profile-form";
import { RolePortalCards } from "../role-portal-cards";
import { PersonAvatar } from "@/components/person-avatar";
import { ReferralStatsCard } from "@/components/referral-stats-card";
import { MeetupLinkCard } from "@/components/meetup-link-card";
import {
  readMeetupLinkForUser,
  toMeetupLinkPublicView,
} from "@/lib/meetup-member-link";
import { isMeetupProConfigured } from "@/lib/meetup";
import { headers } from "next/headers";

const log = createLogger("profile-user-profile-page");

// requireAuth() is the fail-closed gate documented in src/lib/auth.ts: it
// redirects to /setup-required when Clerk isn't configured, and to
// /sign-in when there's no session — same pattern every other role portal
// in (public)/ uses.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "My Profile",
  robots: { index: false, follow: false },
};

const ROLE_LABELS: Record<string, string> = {
  admin: "Organizer",
  organizer: "Organizer",
  speaker: "Speaker",
  sponsor: "Sponsor",
  reviewer: "Reviewer",
  promoter: "Promoter",
  attendee: "Attendee",
};

function roleLabel(role: string | null | undefined): string {
  if (!role) return "Attendee";
  return ROLE_LABELS[role] ?? "Attendee";
}

function formatCfpStatus(status: string): string {
  return status
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export default async function ProfilePage() {
  // Always pass an explicit return path so post-sign-in lands back on
  // /profile (not a stale path from request headers after a prior demo
  // staff preview — see #1116 investigation note).
  const userId = await requireAuth("/profile");
  const user = await getCurrentUser();
  const role = user?.role ?? "attendee";
  const siteOrganization = await prisma.organization.findFirst({
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });

  // #1180 / #2001: attach imported (unowned) registrations and unowned CFP
  // submissions matched by any verified email before the queries below, so
  // linked history shows on this render. Each claim fails independently.
  const verifiedEmails = actorVerifiedEmails(user);
  const [registrationClaim, cfpClaim] = await Promise.allSettled([
    claimImportedRegistrationsForCurrentUser(),
    claimCfpSubmissionsForCurrentUser(),
  ]);
  if (registrationClaim.status === "rejected") {
    log.error("Imported registration claim failed (profile still loads):", registrationClaim.reason instanceof Error ? registrationClaim.reason.name : "unknown");
  }
  if (cfpClaim.status === "rejected") {
    log.error("CFP submission link failed (profile still loads):", cfpClaim.reason instanceof Error ? cfpClaim.reason.name : "unknown");
  }
  // #2001 PR 2: after the CFP link, link this account's applicant record and
  // accepted talks, so public speaker pages show its own profile details.
  await linkSpeakerRecordsForCurrentUser().catch((error: unknown) => {
    log.error("Speaker record link failed (profile still loads):", error instanceof Error ? error.name : "unknown");
  });

  const [
    profile,
    registrations,
    cfpSubmissions,
    reviewScoreCount,
    score,
    referralStats,
    meetupLinkState,
    karmaActivities,
    signupKarmaActivities,
  ] = await Promise.all([
      prisma.userProfile.upsert({
        where: { clerkUserId: userId },
        update: {},
        create: { clerkUserId: userId },
      }),
      prisma.registration.findMany({
        where: { clerkUserId: userId },
        include: {
          event: {
            select: {
              id: true,
              name: true,
              slug: true,
              startDate: true,
              endDate: true,
            },
          },
          ticketType: { select: { name: true } },
        },
        orderBy: { event: { startDate: "desc" } },
      }),
      // Speaker / CFP data — only used for status copy when role is speaker
      // (or admin browsing their own submissions). Cheap even for attendees.
      // #2001: rows this account owns; unowned rows matching a verified email
      // only when the link above failed. Never another account's rows.
      listProfileCfpSubmissions({
        clerkUserId: userId,
        verifiedEmails,
        linkSucceeded: cfpClaim.status === "fulfilled",
      }),
      prisma.cfpScore.count({
        where: { reviewerClerkId: userId },
      }),
      karmaScore(userId),
      getReferralStats(userId),
      readMeetupLinkForUser(userId),
      listActiveKarmaActivities(),
      listSignupKarmaActivities({
        clerkUserId: userId,
        organizationId: siteOrganization?.id ?? null,
      }),
    ]);

  const meetupView = toMeetupLinkPublicView(
    meetupLinkState,
    isMeetupProConfigured()
  );

  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "https";
  const origin = host ? `${proto}://${host}` : "";

  const eventIds = [
    ...new Set(
      referralStats.links
        .map((l) => l.eventId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const eventSlugById =
    eventIds.length > 0
      ? Object.fromEntries(
          (
            await prisma.event.findMany({
              where: { id: { in: eventIds } },
              select: { id: true, slug: true },
            })
          ).map((e) => [e.id, e.slug])
        )
      : ({} as Record<string, string>);

  // Best-effort badge pass on profile view (role thresholds + karma ladder).
  await tryAwardEligibleBadges(userId, {
    roles: role ? [role] : [],
    karmaScore: score,
  });
  const earnedBadges = await listUserBadges(userId);

  const name =
    [user?.firstName, user?.lastName].filter(Boolean).join(" ") ||
    "Your profile";
  const portalSections = getProfilePortalSections(role);

  const statusById: Partial<
    Record<ProfileRoleSection["id"], string>
  > = {};
  if (cfpSubmissions.length > 0) {
    const accepted = cfpSubmissions.filter((s) =>
      ["ACCEPTED", "CONFIRMED"].includes(s.status)
    ).length;
    statusById.speaker =
      accepted > 0
        ? `${cfpSubmissions.length} CFP submission${cfpSubmissions.length === 1 ? "" : "s"} · ${accepted} accepted`
        : `${cfpSubmissions.length} CFP submission${cfpSubmissions.length === 1 ? "" : "s"}`;
  }
  if (reviewScoreCount > 0) {
    statusById.reviewer = `${reviewScoreCount} review${reviewScoreCount === 1 ? "" : "s"} scored`;
  }
  if (registrations.length > 0) {
    // Not a portal card — used only if we later surface a count elsewhere.
  }

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-12 sm:px-6 sm:py-16">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        My profile
      </p>
      <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-center">
        <PersonAvatar
          name={name}
          uploadedAvatarUrl={profile.avatarUrl}
          oauthAvatarUrl={user?.imageUrl}
          loading="eager"
          className="h-16 w-16 border border-gray-200 text-lg"
        />
        <div className="min-w-0">
          <h1 className="text-3xl font-bold tracking-tight text-gray-900">
            {name}
          </h1>
          {user?.email ? (
            <p className="mt-1 truncate text-gray-600">{user.email}</p>
          ) : null}
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2.5 py-0.5 text-xs font-medium text-gray-700">
              {roleLabel(role)}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {score} karma
            </span>
            {meetupView.showOnProfile ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-900">
                Meetup
                {typeof meetupView.meetupsAttended === "number"
                  ? ` · ${meetupView.meetupsAttended} attended`
                  : ""}
                {meetupView.profileUrl ? (
                  <a
                    href={meetupView.profileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center underline-offset-2 hover:underline"
                    aria-label="Open Meetup profile"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                ) : null}
              </span>
            ) : null}
          </p>
        </div>
      </div>

      {/* #2001: what is linked to this account, and how to link more. */}
      <ProfileFoundRecordsSection
        records={summarizeProfileFoundRecords({
          registrations,
          cfpSubmissions,
        })}
      />

      {/* Full Clerk account UI (profile, security, connected socials, sessions)
          embedded here — not the UserButton modal (#747). */}
      <ClerkAccountSection />

      <section
        aria-labelledby="profile-rewards-heading"
        className="mt-8 rounded-lg border border-gray-200 bg-gray-50 p-4"
      >
        <h2
          id="profile-rewards-heading"
          className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-gray-900"
        >
          <Award className="h-4 w-4 text-[#0055FF]" aria-hidden="true" />
          Rewards
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Earn karma by completing your profile, submitting CFPs, reviewing
          events, signing up for sessions, sharing events, and referring friends.
          Badges unlock automatically.
        </p>
        <p className="mt-3 text-2xl font-bold tabular-nums text-gray-900">
          {score}
          <span className="ml-2 text-sm font-medium text-gray-500">
            total karma
          </span>
        </p>
        <KarmaDefinitions
          activities={karmaActivities}
          className="mt-4 border-t border-gray-200 pt-4"
        />
        {earnedBadges.length === 0 ? (
          <p className="mt-3 text-sm text-gray-600">
            No badges yet — keep engaging to unlock Liftoff and more.
          </p>
        ) : (
          <ul className="mt-4 flex flex-wrap gap-2">
            {earnedBadges.map((ub) => (
              <li
                key={ub.id}
                className="inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-800 shadow-sm"
                title={ub.badge.description ?? undefined}
              >
                {ub.badge.iconUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={ub.badge.iconUrl}
                    alt=""
                    className="h-5 w-5 rounded-full object-cover"
                  />
                ) : (
                  <Award
                    className="h-4 w-4 text-amber-500"
                    aria-hidden="true"
                  />
                )}
                <span className="font-medium">{ub.badge.name}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ReferralStatsCard
        totalClicks={referralStats.totalClicks}
        totalConversions={referralStats.totalConversions}
        referSignupKarma={referralStats.referSignupKarma}
        shareContentKarma={referralStats.shareContentKarma}
        links={referralStats.links.map((link) => {
          const slug = link.eventId
            ? eventSlugById[link.eventId]
            : undefined;
          const path = slug
            ? `/events/${encodeURIComponent(slug)}/register?ref=${encodeURIComponent(link.code)}`
            : `/events?ref=${encodeURIComponent(link.code)}`;
          return {
            id: link.id,
            code: link.code,
            channel: link.channel,
            clicks: link.clicks,
            conversions: link.conversions,
            url: origin ? `${origin}${path}` : path,
          };
        })}
      />

      <RolePortalCards sections={portalSections} statusById={statusById} />

      <div className="mt-10">
        <ProfileForm
          accountName={name === "Your profile" ? null : name}
          accountEmail={user?.email ?? null}
          oauthImageUrl={user?.imageUrl ?? null}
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

      <MeetupLinkCard
        initial={{
          proConfigured: meetupView.proConfigured,
          displayConsent: meetupView.displayConsent,
          profileUrlInput: meetupView.profileUrlInput,
          showOnProfile: meetupView.showOnProfile,
          isGroupMember: meetupView.isGroupMember,
          profileUrl: meetupView.profileUrl,
          meetupsAttended: meetupView.meetupsAttended,
          lastSyncedAt: meetupView.lastSyncedAt,
        }}
      />

      <ProfileKarmaGrow
        activities={signupKarmaActivities}
        initialScore={score}
        meetupInitial={null}
        email={user?.email ?? null}
      />

      <section
        aria-labelledby="profile-registrations-heading"
        className="mt-12"
      >
        <h2
          id="profile-registrations-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-900"
        >
          Your tickets &amp; events
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Registrations linked to this account. Manage event details from each
          event page.
        </p>
        {registrations.length === 0 ? (
          <p className="mt-3 text-sm text-gray-600">
            You haven&apos;t registered for any events yet.{" "}
            <Link
              href="/events"
              className="font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
            >
              Browse events
            </Link>
            .
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {registrations.map((reg) => (
              <li
                key={reg.id}
                className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-semibold text-gray-900">
                    <span>{reg.event.name}</span>
                    {reg.registrationSource !== "NATIVE" ? (
                      <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        Imported
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-500">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {format(new Date(reg.event.startDate), "MMM d, yyyy")} –{" "}
                      {format(new Date(reg.event.endDate), "MMM d, yyyy")}
                    </span>
                    {reg.ticketType?.name ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Ticket className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {reg.ticketType.name}
                      </span>
                    ) : null}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-3">
                  {reg.status === "CONFIRMED" ? (
                    <Link
                      href={`/events/${reg.event.slug}/me`}
                      className="inline-flex items-center gap-1 text-sm font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
                    >
                      Event home
                    </Link>
                  ) : null}
                  <Link
                    href={`/events/${reg.event.slug}`}
                    className="inline-flex items-center gap-1 text-sm font-medium text-gray-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
                  >
                    View event{" "}
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {role === "speaker" || cfpSubmissions.length > 0 ? (
        <section
          aria-labelledby="profile-cfp-heading"
          className="mt-12"
        >
          <h2
            id="profile-cfp-heading"
            className="text-sm font-semibold uppercase tracking-wide text-gray-900"
          >
            CFP &amp; sessions
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            Status overview only — full speaker tools live in the{" "}
            <Link
              href="/speaker"
              className="font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
            >
              speaker portal
            </Link>
            .
          </p>
          {cfpSubmissions.length === 0 ? (
            <p className="mt-3 text-sm text-gray-600">
              No CFP submissions linked to this account yet.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {cfpSubmissions.map((sub) => (
                <li
                  key={sub.id}
                  className="rounded-lg border border-gray-200 bg-white p-4"
                >
                  <p className="font-semibold text-gray-900">{sub.talkTitle}</p>
                  <p className="mt-1 text-sm text-gray-600">
                    {sub.event.name}
                    {" · "}
                    <span className="font-medium text-gray-800">
                      {formatCfpStatus(sub.status)}
                    </span>
                  </p>
                  <Link
                    href={`/events/${sub.event.slug}/cfp`}
                    className="mt-2 inline-flex text-sm font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
                  >
                    View CFP for this event
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </main>
  );
}
