/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { cache, type ReactNode } from "react";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  FileText,
  Film,
  Link2,
  MapPin,
  ExternalLink,
  ImageIcon,
  Sparkles,
} from "lucide-react";
import { SocialIcon } from "@/components/social-icon";
import {
  toPublicSponsorBoothView,
  toVideoEmbedUrl,
  type PublicSponsorBoothView,
} from "@/lib/public-sponsor-booth";
import { publicWebsiteUrl } from "@/lib/placeholder-contact";
import { eventPageTitle } from "@/lib/page-title";
import { looksLikeCuid } from "@/lib/sponsor-public-path";
import { isPublicEventSponsor } from "@/lib/public-sponsors";
import { slugify } from "@/lib/slug";
import { partnerKindForTier } from "@/lib/community-partners-core";
import { loadPartnerDiscountCodeView } from "@/lib/partner-discount-code-server";
import {
  isPartnerDiscountCodePublished,
  partnerRegisterCta,
  type PartnerRegisterCta,
} from "@/lib/partner-discount-code";
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
} from "@/lib/external-ticket";
/* eslint-disable @next/next/no-img-element */

const PUBLIC_EVENT_SELECT = {
  name: true,
  slug: true,
  seedBatch: true,
  demoMode: true,
  status: true,
  endDate: true,
  externalTicketUrl: true,
} as const;

const resolveEventSponsor = cache(async function resolveEventSponsor(
  eventSlug: string,
  segment: string,
) {
  if (looksLikeCuid(segment)) {
    const byId = await prisma.eventSponsor.findUnique({
      where: { id: segment },
      include: {
        event: { select: PUBLIC_EVENT_SELECT },
        sponsor: {
          select: {
            companyName: true,
            website: true,
            logoUrl: true,
            description: true,
            linkedinUrl: true,
            xHandle: true,
          },
        },
        tier: { select: { name: true, kind: true, price: true } },
        virtualBooth: {
          include: {
            offers: { orderBy: { displayOrder: "asc" } },
            assets: { orderBy: { displayOrder: "asc" } },
          },
        },
      },
    });
    // Resolve paid deals publicly regardless of stage; unpaid deals require COMMITTED or PAID.
    if (
      byId &&
      byId.event.slug === eventSlug &&
      isPublicEventSponsor(byId)
    ) {
      return byId;
    }
  }

  // Prefer slugified company name (no schema slug column).
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true },
  });
  if (!event) return null;

  const candidates = await prisma.eventSponsor.findMany({
    where: { eventId: event.id },
    include: {
      event: { select: PUBLIC_EVENT_SELECT },
      sponsor: {
        select: {
          companyName: true,
          website: true,
          logoUrl: true,
          description: true,
          linkedinUrl: true,
          xHandle: true,
        },
      },
      tier: { select: { name: true, kind: true, price: true } },
      virtualBooth: {
        include: {
          offers: { orderBy: { displayOrder: "asc" } },
          assets: { orderBy: { displayOrder: "asc" } },
        },
      },
    },
  });

  // Resolve paid deals publicly regardless of stage; unpaid deals require COMMITTED or PAID.
  // A slug shared by two public sponsors names neither, so it never opens the wrong one.
  const matches = candidates.filter(
    (es) => slugify(es.sponsor.companyName) === segment && isPublicEventSponsor(es)
  );
  return matches.length === 1 ? matches[0] : null;
});

type ResolvedEventSponsor = NonNullable<
  Awaited<ReturnType<typeof resolveEventSponsor>>
>;

/**
 * Community and media partners get the sponsor booth page plus a Register
 * button. The code is read only when the organizer opted this partner in to
 * publishing it, and never for demo events (their portal preview is masked).
 */
async function loadPartnerRegisterCta(
  es: ResolvedEventSponsor,
  eventSlug: string,
): Promise<PartnerRegisterCta | null> {
  const registrationOpen =
    !isEventRegistrationClosed({
      status: es.event.status,
      endDate: es.event.endDate,
    }) && !hasExternalTicketConfigured(es.event.externalTicketUrl);
  const publishCode =
    registrationOpen && isPartnerDiscountCodePublished(es) && !es.event.demoMode;
  const code = publishCode ? await loadPartnerDiscountCodeView(es) : null;
  return partnerRegisterCta({ eventSlug, registrationOpen, publishCode, code });
}

const partnerPageView = cache(async function partnerPageView(
  eventSlug: string,
  segment: string,
) {
  const es = await resolveEventSponsor(eventSlug, segment);
  if (!es) return null;
  const isPartner = Boolean(partnerKindForTier(es.tier));
  const registerCta = isPartner
    ? await loadPartnerRegisterCta(es, eventSlug)
    : null;
  return { es, isPartner, registerCta };
});

export async function generateSponsorDetailMetadata(
  {
    params,
  }: {
    params: Promise<{ eventSlug: string; eventSponsorId: string }>;
  },
  options: { partnerOnly?: boolean } = {},
): Promise<Metadata> {
  const { eventSlug, eventSponsorId } = await params;
  const view = await partnerPageView(eventSlug, eventSponsorId);
  if (!view || (options.partnerOnly && !view.isPartner)) {
    return { title: options.partnerOnly ? "Partner Not Found" : "Sponsor Not Found" };
  }
  const { es, registerCta } = view;
  return {
    title: eventPageTitle(es.sponsor.companyName, es.event.name),
    description:
      es.sponsor.description ||
      `${es.sponsor.companyName} at ${es.event.name}`,
    ...(registerCta?.carriesCode
      ? { robots: { index: false, follow: false } }
      : {}),
  };
}

/**
 * Public marketing booth — STRICTLY public data only.
 * Does not load or render private portal data (passes inventory, benefit
 * completion, registrations, auth ids, contact emails/phones, payment fields).
 * Route segment may be a company-name slug or a legacy EventSponsor CUID.
 */
export async function renderSponsorDetailPage(
  {
    params,
  }: {
    params: Promise<{ eventSlug: string; eventSponsorId: string }>;
  },
  options: { partnerOnly?: boolean } = {},
) {
  const { eventSlug, eventSponsorId } = await params;
  const view = await partnerPageView(eventSlug, eventSponsorId);
  if (!view || (options.partnerOnly && !view.isPartner)) notFound();
  const { es, isPartner, registerCta } = view;

  const booth = toPublicSponsorBoothView(es);
  // Strip placeholder websites before any CTA renders.
  booth.website = publicWebsiteUrl(booth.website, es.event);
  return (
    <PublicSponsorBooth
      booth={booth}
      isPartner={isPartner}
      registerCta={registerCta}
    />
  );
}

function PublicSponsorBooth({
  booth,
  isPartner,
  registerCta,
}: {
  booth: PublicSponsorBoothView;
  isPartner: boolean;
  registerCta: PartnerRegisterCta | null;
}) {
  const embed = booth.videoUrl ? toVideoEmbedUrl(booth.videoUrl) : null;
  const images = booth.assets.filter((a) => a.kind === "IMAGE");
  const files = booth.assets.filter((a) => a.kind !== "IMAGE");
  const xHref = booth.xHandle
    ? booth.xHandle.startsWith("http")
      ? booth.xHandle
      : `https://x.com/${booth.xHandle.replace(/^@/, "")}`
    : null;
  const tierLabel = isPartner
    ? booth.tierName
    : booth.tierKind === "ORGANIZING"
      ? "Organizing Sponsor"
      : booth.tierKind === "MEDIA"
        ? booth.tierName || "Media Partner"
        : `${booth.tierName} Sponsor`;
  const hasSocial = Boolean(booth.website || booth.linkedinUrl || xHref);
  const hasOffers = booth.offers.length > 0;
  const hasContent =
    Boolean(booth.body || booth.description || booth.headline) ||
    hasOffers ||
    Boolean(booth.videoUrl) ||
    booth.assets.length > 0;

  return (
    <div className="container mx-auto max-w-4xl px-4 py-12">
      <Link
        href={`/events/${booth.eventSlug}/${isPartner ? "partners" : "sponsors"}`}
        className="text-sm text-primary hover:underline"
      >
        {isPartner ? "← All partners" : "← All sponsors"}
      </Link>

      {/* ── Hero ─────────────────────────────────────────── */}
      <header className="mt-6 overflow-hidden rounded-2xl border border-border bg-card">
        <div className="bg-gradient-to-br from-primary/10 via-card to-card px-6 py-8 sm:px-10 sm:py-10">
          <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-center">
            {booth.logoUrl ? (
              <div className="flex h-24 w-40 shrink-0 items-center justify-center rounded-xl border border-border bg-white p-3 shadow-sm">
                <img
                  src={booth.logoUrl}
                  alt={`${booth.companyName} logo`}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            ) : (
              <div
                className="flex h-24 w-40 shrink-0 items-center justify-center rounded-xl border border-dashed border-border bg-muted/40 text-muted-foreground"
                aria-hidden
              >
                <ImageIcon className="h-8 w-8 opacity-50" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
                  {booth.companyName}
                </h1>
                <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                  {tierLabel}
                </span>
              </div>
              {booth.headline ? (
                <p className="mt-2 text-lg text-muted-foreground">{booth.headline}</p>
              ) : booth.description ? (
                <p className="mt-2 line-clamp-2 text-muted-foreground">
                  {booth.description}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                {booth.boothNumber && (
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5" /> Booth {booth.boothNumber}
                  </span>
                )}
                {hasSocial && (
                  <div className="flex flex-wrap items-center gap-3">
                    {booth.linkedinUrl && (
                      <a
                        href={booth.linkedinUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 text-primary hover:underline"
                        aria-label={`${booth.companyName} on LinkedIn`}
                      >
                        <SocialIcon platform="linkedin" className="h-3.5 w-3.5" />{" "}
                        LinkedIn
                      </a>
                    )}
                    {xHref && (
                      <a
                        href={xHref}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 text-primary hover:underline"
                        aria-label={`${booth.companyName} on X`}
                      >
                        <SocialIcon platform="x" className="h-3.5 w-3.5" /> X
                      </a>
                    )}
                  </div>
                )}
              </div>
              {(booth.website || registerCta) && (
                <div className="mt-5 flex flex-wrap gap-3">
                  {registerCta && (
                    <Link
                      href={registerCta.href}
                      className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
                    >
                      {registerCta.label}
                    </Link>
                  )}
                  {booth.website && (
                  <a
                    href={booth.website}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
                  >
                    Visit website
                    <ExternalLink className="h-4 w-4" />
                  </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* ── About / body ─────────────────────────────────── */}
      {booth.body ? (
        <section className="mt-8" aria-labelledby="booth-about-heading">
          <h2 id="booth-about-heading" className="mb-3 text-lg font-bold">
            About {booth.companyName}
          </h2>
          <div className="whitespace-pre-line rounded-xl border border-border bg-card p-6 leading-relaxed">
            {booth.body}
          </div>
        </section>
      ) : booth.description && booth.headline ? (
        <section className="mt-8" aria-labelledby="booth-about-heading">
          <h2 id="booth-about-heading" className="mb-3 text-lg font-bold">
            About {booth.companyName}
          </h2>
          <div className="whitespace-pre-line rounded-xl border border-border bg-card p-6 leading-relaxed text-muted-foreground">
            {booth.description}
          </div>
        </section>
      ) : null}

      {/* ── Offers (only when the sponsor published at least one) ── */}
      {hasOffers && (
        <section className="mt-8" aria-labelledby="booth-offers-heading">
          <h2 id="booth-offers-heading" className="mb-4 text-lg font-bold">
            Offers from {booth.companyName}
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {booth.offers.map((o) => (
              <article
                key={o.id}
                className="flex flex-col rounded-xl border border-border bg-card p-5 shadow-sm transition-shadow hover:shadow-md"
              >
                <h3 className="font-semibold">{o.title}</h3>
                {o.description ? (
                  <p className="mt-2 flex-1 text-sm text-muted-foreground">
                    {o.description}
                  </p>
                ) : (
                  <p className="mt-2 flex-1 text-sm text-muted-foreground/60">
                    &nbsp;
                  </p>
                )}
                <a
                  href={o.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-4 inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-4 py-2 text-center text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
                >
                  {o.ctaLabel}
                  <ExternalLink className="h-3.5 w-3.5 opacity-80" />
                </a>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* ── Video ────────────────────────────────────────── */}
      {(embed || booth.videoUrl) && (
        <section className="mt-8" aria-labelledby="booth-video-heading">
          <h2 id="booth-video-heading" className="mb-3 text-lg font-bold">
            Watch
          </h2>
          {embed ? (
            <div className="aspect-video overflow-hidden rounded-xl border border-border shadow-sm">
              <iframe
                src={embed}
                className="h-full w-full"
                allowFullScreen
                title={`${booth.companyName} video`}
                loading="lazy"
                referrerPolicy="strict-origin-when-cross-origin"
              />
            </div>
          ) : booth.videoUrl ? (
            <a
              href={booth.videoUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 rounded-xl border border-border bg-card px-5 py-4 text-sm font-medium text-primary hover:bg-muted/40"
            >
              <Film className="h-5 w-5" /> Watch our video
              <ExternalLink className="ml-auto h-4 w-4 opacity-70" />
            </a>
          ) : null}
        </section>
      )}

      {/* ── Image gallery ────────────────────────────────── */}
      {images.length > 0 && (
        <section className="mt-8" aria-labelledby="booth-gallery-heading">
          <h2 id="booth-gallery-heading" className="mb-3 text-lg font-bold">
            Gallery
          </h2>
          <div
            className={`grid gap-4 ${
              images.length === 1
                ? "grid-cols-1"
                : "grid-cols-1 sm:grid-cols-2"
            }`}
          >
            {images.map((a) => (
              <figure key={a.id} className="overflow-hidden rounded-xl border border-border bg-card">
                <img
                  src={a.url}
                  alt={a.title || `${booth.companyName} booth image`}
                  className="w-full object-cover"
                />
                {a.title && (
                  <figcaption className="px-3 py-2 text-xs text-muted-foreground">
                    {a.title}
                  </figcaption>
                )}
              </figure>
            ))}
          </div>
        </section>
      )}

      {/* ── Resources / non-image assets ─────────────────── */}
      {files.length > 0 && (
        <section className="mt-8" aria-labelledby="booth-resources-heading">
          <h2 id="booth-resources-heading" className="mb-3 text-lg font-bold">
            Resources
          </h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {files.map((a) => (
              <li key={a.id}>
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-3 px-4 py-3 text-sm text-primary transition-colors hover:bg-muted/40"
                >
                  {a.kind === "PDF" ? (
                    <FileText className="h-4 w-4 shrink-0" />
                  ) : a.kind === "VIDEO" ? (
                    <Film className="h-4 w-4 shrink-0" />
                  ) : (
                    <Link2 className="h-4 w-4 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {a.title || a.url}
                  </span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {a.kind}
                  </span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ── Empty booth (no content at all) ──────────────── */}
      {!hasContent && (
        <section className="mt-8">
          <EmptyState
            icon={<Sparkles className="h-5 w-5" />}
            title={`${booth.companyName} is a ${tierLabel.toLowerCase()}`}
            body={`This sponsor is part of ${booth.eventName}. Their full booth page is still being set up — visit their website for more, or check back closer to the event.`}
            cta={
              booth.website ? (
                <a
                  href={booth.website}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
                >
                  Visit website <ExternalLink className="h-4 w-4" />
                </a>
              ) : null
            }
          />
        </section>
      )}

      {/* ── Footer CTA ───────────────────────────────────── */}
      {booth.website && hasContent && (
        <div className="mt-10 flex flex-col items-center gap-3 rounded-2xl border border-border bg-muted/30 px-6 py-8 text-center">
          <p className="text-sm text-muted-foreground">
            Want to learn more about {booth.companyName}?
          </p>
          <a
            href={booth.website}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-6 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
          >
            Visit website
            <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      )}
    </div>
  );
}

function EmptyState({
  icon,
  title,
  body,
  cta,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  cta?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-muted/20 px-6 py-10 text-center">
      <div className="mb-3 text-muted-foreground">{icon}</div>
      <p className="font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">{body}</p>
      {cta}
    </div>
  );
}
