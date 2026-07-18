/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import Link from "next/link";
import { FileText, Film, Link2, MapPin } from "lucide-react";
import { SocialIcon } from "@/components/social-icon";
/* eslint-disable @next/next/no-img-element */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string; eventSponsorId: string }>;
}) {
  const { eventSponsorId } = await params;
  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    include: { sponsor: true, event: { select: { name: true } } },
  });
  if (!es) return { title: "Sponsor Not Found" };
  return {
    title: `${es.sponsor.companyName} - ${es.event.name}`,
    description: es.sponsor.description || `${es.sponsor.companyName} at ${es.event.name}`,
  };
}

function toEmbedUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtube.com") && u.searchParams.get("v")) {
      return `https://www.youtube.com/embed/${u.searchParams.get("v")}`;
    }
    if (u.hostname === "youtu.be") {
      return `https://www.youtube.com/embed${u.pathname}`;
    }
    if (u.hostname.includes("vimeo.com")) {
      return `https://player.vimeo.com/video${u.pathname}`;
    }
  } catch {
    return null;
  }
  return null;
}

export default async function SponsorDetailPage({
  params,
}: {
  params: Promise<{ eventSlug: string; eventSponsorId: string }>;
}) {
  const { eventSlug, eventSponsorId } = await params;

  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    include: {
      event: { select: { name: true, slug: true } },
      sponsor: true,
      tier: true,
      virtualBooth: {
        include: {
          offers: { orderBy: { displayOrder: "asc" } },
          assets: { orderBy: { displayOrder: "asc" } },
        },
      },
    },
  });

  if (!es || es.event.slug !== eventSlug) notFound();

  const vb = es.virtualBooth?.isPublished ? es.virtualBooth : null;
  const embed = vb?.videoUrl ? toEmbedUrl(vb.videoUrl) : null;
  const images = vb?.assets.filter((a) => a.kind === "IMAGE") ?? [];
  const files = vb?.assets.filter((a) => a.kind !== "IMAGE") ?? [];

  return (
    <div className="container mx-auto max-w-4xl px-4 py-12">
      <Link href={`/events/${eventSlug}/sponsors`} className="text-sm text-primary hover:underline">
        ← All sponsors
      </Link>

      <div className="mt-4 flex flex-col items-start gap-6 sm:flex-row sm:items-center">
        {(es.logoUrl || es.sponsor.logoUrl) && (
          <img
            src={es.logoUrl || es.sponsor.logoUrl || ""}
            alt={es.sponsor.companyName}
            className="h-20 w-auto max-w-[200px] object-contain"
          />
        )}
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold md:text-3xl">{es.sponsor.companyName}</h1>
            <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
              {es.tier.kind === "ORGANIZING" ? "Organizing Sponsor" : `${es.tier.name} Sponsor`}
            </span>
          </div>
          {es.sponsor.description && !vb?.headline && (
            <p className="mt-1 text-muted-foreground">{es.sponsor.description}</p>
          )}
          {vb?.headline && <p className="mt-1 text-lg text-muted-foreground">{vb.headline}</p>}
          <div className="mt-2 flex flex-wrap gap-4 text-sm">
            {es.sponsor.website && (
              <a href={es.sponsor.website} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-primary hover:underline">
                <SocialIcon platform="website" className="h-3.5 w-3.5" /> Website
              </a>
            )}
            {es.boothNumber && (
              <span className="flex items-center gap-1 text-muted-foreground">
                <MapPin className="h-3.5 w-3.5" /> Booth {es.boothNumber}
              </span>
            )}
          </div>
        </div>
      </div>

      {vb?.body && (
        <div className="mt-8 whitespace-pre-line rounded-xl border border-border bg-card p-6 leading-relaxed">
          {vb.body}
        </div>
      )}

      {vb && vb.offers.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-4 text-lg font-bold">Offers from {es.sponsor.companyName}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {vb.offers.map((o) => (
              <div key={o.id} className="flex flex-col rounded-xl border border-border bg-card p-5">
                <h3 className="font-semibold">{o.title}</h3>
                {o.description && <p className="mt-1 flex-1 text-sm text-muted-foreground">{o.description}</p>}
                <a
                  href={o.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-center text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
                >
                  {o.ctaLabel}
                </a>
              </div>
            ))}
          </div>
        </section>
      )}

      {embed && (
        <section className="mt-8">
          <div className="aspect-video overflow-hidden rounded-xl border border-border">
            <iframe src={embed} className="h-full w-full" allowFullScreen title={`${es.sponsor.companyName} video`} />
          </div>
        </section>
      )}
      {vb?.videoUrl && !embed && (
        <p className="mt-6 text-sm">
          <a href={vb.videoUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-primary hover:underline">
            <Film className="h-4 w-4" /> Watch our video
          </a>
        </p>
      )}

      {images.length > 0 && (
        <section className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {images.map((a) => (
            <img key={a.id} src={a.url} alt={a.title || es.sponsor.companyName} className="w-full rounded-xl border border-border object-cover" />
          ))}
        </section>
      )}

      {files.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 text-lg font-bold">Resources</h2>
          <ul className="space-y-2">
            {files.map((a) => (
              <li key={a.id}>
                <a href={a.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm text-primary hover:underline">
                  {a.kind === "PDF" ? <FileText className="h-4 w-4" /> : a.kind === "VIDEO" ? <Film className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
                  {a.title || a.url}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
