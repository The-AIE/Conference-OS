/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { boothAvailability } from "@/lib/services/sponsorship";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Check, Mail, Store } from "lucide-react";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  if (!event) return { title: "Event Not Found" };
  return {
    title: `Sponsorship Prospectus - ${event.name}`,
    description: `Sponsorship levels, benefits, and add-ons for ${event.name}`,
  };
}

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export default async function ProspectusPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      sponsorTiers: {
        where: { isPublished: true },
        orderBy: { displayOrder: "asc" },
        include: {
          benefitItems: { orderBy: { displayOrder: "asc" } },
          _count: { select: { eventSponsors: true } },
        },
      },
      sponsorAddOns: {
        where: { isActive: true },
        orderBy: { displayOrder: "asc" },
        include: { _count: { select: { purchases: true } } },
      },
    },
  });

  if (!event) notFound();

  const levels = event.sponsorTiers.filter((t) => t.kind === "LEVEL");
  const organizing = event.sponsorTiers.filter((t) => t.kind === "ORGANIZING");
  const booths = await boothAvailability(event.id);
  const contactEmail = event.supportEmail;

  return (
    <div className="container mx-auto max-w-6xl px-4 py-12">
      <div className="mb-12 text-center">
        <h1 className="text-2xl font-bold md:text-3xl">Sponsorship Prospectus</h1>
        <p className="mt-2 text-muted-foreground">{event.name}</p>
        <p className="mx-auto mt-4 max-w-2xl text-sm text-muted-foreground">
          Put your brand in front of the businesses building with AI — on stage, on the expo floor, in email
          mailings to an audience of 80,000+, and in your own virtual booth on the event site.
        </p>
        {contactEmail && (
          <a
            href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Sponsoring ${event.name}`)}`}
            className="mt-6 inline-flex items-center gap-2 rounded-md bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            <Mail className="h-4 w-4" /> Talk to us about sponsoring
          </a>
        )}
      </div>

      {levels.length === 0 ? (
        <p className="text-center text-muted-foreground">The prospectus for this event is coming soon.</p>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {levels.map((tier) => {
            const soldOut = tier.maxSponsors != null && tier._count.eventSponsors >= tier.maxSponsors;
            const remaining = tier.maxSponsors != null ? tier.maxSponsors - tier._count.eventSponsors : null;
            return (
              <div
                key={tier.id}
                className={`flex flex-col rounded-2xl border bg-card p-6 ${
                  tier.displayOrder === 0 ? "border-primary shadow-md" : "border-border"
                }`}
              >
                <h2 className="text-xl font-bold">{tier.name}</h2>
                <p className="mt-1 text-2xl font-bold text-primary">{dollars(tier.price)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {soldOut ? (
                    <span className="font-semibold text-orange-500">Sold out</span>
                  ) : tier.maxSponsors != null ? (
                    `${remaining} of ${tier.maxSponsors} available`
                  ) : (
                    "Availability open"
                  )}
                </p>
                {tier.description && <p className="mt-3 text-sm text-muted-foreground">{tier.description}</p>}
                <ul className="mt-4 flex-1 space-y-2.5">
                  {tier.benefitItems.map((b) => (
                    <li key={b.id} className="flex items-start gap-2">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span className="text-sm">
                        <span className="font-medium">
                          {b.name}
                          {b.quantity ? ` × ${b.quantity}` : ""}
                        </span>
                        <span className="block text-xs text-muted-foreground">{b.description}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {contactEmail && !soldOut && (
                  <a
                    href={`mailto:${contactEmail}?subject=${encodeURIComponent(`${tier.name} sponsorship — ${event.name}`)}`}
                    className="mt-6 rounded-md border border-primary px-4 py-2 text-center text-sm font-semibold text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                  >
                    Become a {tier.name} sponsor
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {event.sponsorAddOns.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-2 text-center text-xl font-bold">Add-On Sponsorships</h2>
          <p className="mx-auto mb-6 max-w-2xl text-center text-sm text-muted-foreground">
            High-visibility one-offs layered on top of any sponsorship level. One of each — first come, first served.
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {event.sponsorAddOns.map((a) => {
              const soldOut = a._count.purchases >= a.inventory;
              return (
                <div key={a.id} className="rounded-xl border border-border bg-card p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold">{a.name}</h3>
                    <span className="font-semibold text-primary">{dollars(a.price)}</span>
                  </div>
                  {a.description && <p className="mt-1 text-sm text-muted-foreground">{a.description}</p>}
                  <p className="mt-2 text-xs">
                    {soldOut ? (
                      <span className="font-semibold text-orange-500">Sold out</span>
                    ) : (
                      <span className="text-muted-foreground">
                        {a.inventory - a._count.purchases} of {a.inventory} available
                      </span>
                    )}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {Object.keys(booths).length > 0 && (
        <section className="mt-16">
          <h2 className="mb-2 flex items-center justify-center gap-2 text-center text-xl font-bold">
            <Store className="h-5 w-5" /> Expo Booth Availability
          </h2>
          <p className="mx-auto mb-6 max-w-2xl text-center text-sm text-muted-foreground">
            Sponsors pick their own booth from the live floor map in the sponsor portal.
          </p>
          <div className="mx-auto flex max-w-xl flex-wrap justify-center gap-4">
            {Object.entries(booths).map(([size, s]) => (
              <div key={size} className="rounded-xl border border-border bg-card px-6 py-4 text-center">
                <p className="text-lg font-bold">{size}</p>
                <p className="text-sm text-muted-foreground">
                  {s.available} of {s.total} available
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {organizing.length > 0 && (
        <p className="mt-16 text-center text-sm text-muted-foreground">
          {event.name} is produced with our organizing sponsors —{" "}
          <Link href={`/events/${eventSlug}/sponsors`} className="text-primary hover:underline">
            meet all our sponsors
          </Link>
          .
        </p>
      )}
    </div>
  );
}
