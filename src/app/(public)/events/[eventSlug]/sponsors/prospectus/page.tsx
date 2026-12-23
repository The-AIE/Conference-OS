/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { PackProspectus } from "@/components/pack-prospectus";
import { prisma } from "@/lib/db";
import { boothAvailability } from "@/lib/services/sponsorship-read";
import { visibleEventSponsorWhere } from "@/lib/community-partner-retirement";
import {
  buildBenefitMatrix,
  isMatrixIncluded,
  MATRIX_EXCLUDED,
  MATRIX_INCLUDED,
} from "@/lib/prospectus-pdf";
import {
  commercialProspectusPublished,
  prospectusFor,
  UNPUBLISHED_PROSPECTUS_MESSAGE,
} from "@/lib/content-pack";
import { loadContentPack } from "@/lib/content-pack-load";
import { publicContactEmail } from "@/lib/placeholder-contact";
import { eventPageTitle } from "@/lib/page-title";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Check, Download, Mail, Store } from "lucide-react";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const pack = loadContentPack();
  const editorial = prospectusFor(pack, eventSlug);
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  if (!event) return { title: "Event Not Found" };
  if (editorial && !commercialProspectusPublished(pack, eventSlug)) {
    return {
      title: eventPageTitle(editorial.title, event.name),
      description: editorial.lede,
    };
  }
  return {
    title: eventPageTitle("Sponsorship Prospectus", event.name),
    description: `Sponsorship levels, benefits, and add-ons for ${event.name}`,
  };
}

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function availabilityLabel(opts: {
  max: number | null | undefined;
  sold: number;
  openLabel?: string;
}) {
  const { max, sold, openLabel = "Availability open" } = opts;
  if (max == null) return { text: openLabel, soldOut: false, onlyN: null as number | null };
  const remaining = max - sold;
  if (remaining <= 0) return { text: "Sold out", soldOut: true, onlyN: null };
  if (remaining === 1) return { text: "Only 1 left", soldOut: false, onlyN: 1 };
  if (remaining <= 2) return { text: `Only ${remaining} left`, soldOut: false, onlyN: remaining };
  return { text: `${remaining} of ${max} available`, soldOut: false, onlyN: remaining };
}

export default async function ProspectusPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const pack = loadContentPack();
  const editorial = prospectusFor(pack, eventSlug);
  // Prices, inventory, and the PDF stay private until the pack sets pdf to
  // "database" for this slug. No column on Event publishes them.
  if (!commercialProspectusPublished(pack, eventSlug)) {
    const row = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });
    if (!row) notFound();
    if (editorial) return <PackProspectus prospectus={editorial} eventSlug={eventSlug} />;
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center">
        <h1 className="text-2xl font-bold md:text-3xl">Sponsorship opportunities</h1>
        <p className="mt-4 text-muted-foreground">{UNPUBLISHED_PROSPECTUS_MESSAGE}</p>
        <p className="mt-6">
          <Link href={`/events/${eventSlug}/sponsors`} className="text-primary hover:underline">
            Back to sponsors
          </Link>
        </p>
      </main>
    );
  }
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      sponsorTiers: {
        where: { isPublished: true },
        orderBy: { displayOrder: "asc" },
        include: {
          benefitItems: { orderBy: { displayOrder: "asc" } },
          _count: { select: { eventSponsors: { where: visibleEventSponsorWhere() } } },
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
  const contactEmail = publicContactEmail(event.supportEmail, event);
  const showAvailability = event.showProspectusAvailability === true;
  const { benefitNames, matrix } = buildBenefitMatrix(levels);

  return (
    <div className="container mx-auto max-w-6xl px-4 py-12">
      <div className="mb-12 text-center">
        <h1 className="text-2xl font-bold md:text-3xl">Sponsorship Prospectus</h1>
        <p className="mt-2 text-muted-foreground">{event.name}</p>
        <p className="mx-auto mt-4 max-w-2xl text-sm text-muted-foreground">
          Put your brand in front of the people at the event — on stage, on the expo floor, in email, and in a virtual booth on the event site.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {contactEmail && (
            <a
              href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Sponsoring ${event.name}`)}`}
              className="inline-flex items-center gap-2 rounded-md bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Mail className="h-4 w-4" /> Talk to us about sponsoring
            </a>
          )}
          <a
            href={`/events/${eventSlug}/sponsors/prospectus/pdf`}
            download
            className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-muted"
          >
            <Download className="h-4 w-4" /> Download PDF
          </a>
        </div>
      </div>

      {levels.length === 0 ? (
        <p className="text-center text-muted-foreground">The prospectus for this event is coming soon.</p>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {levels.map((tier) => {
            const avail = availabilityLabel({
              max: tier.maxSponsors,
              sold: tier._count.eventSponsors,
            });
            return (
              <div
                key={tier.id}
                className={`flex flex-col rounded-2xl border bg-card p-6 ${
                  tier.displayOrder === 0 ? "border-primary shadow-md" : "border-border"
                }`}
              >
                <h2 className="text-xl font-bold">{tier.name}</h2>
                <p className="mt-1 text-2xl font-bold text-primary">{dollars(tier.price)}</p>
                {showAvailability && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {avail.soldOut ? (
                      <span className="font-semibold text-orange-500">Sold out</span>
                    ) : (
                      avail.text
                    )}
                  </p>
                )}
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
                {contactEmail && !(showAvailability && avail.soldOut) && (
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

      {levels.length > 0 && benefitNames.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-2 text-center text-xl font-bold">Benefits by level</h2>
          <p className="mx-auto mb-6 max-w-2xl text-center text-sm text-muted-foreground">
            Compare what each sponsorship level includes. Scroll horizontally on smaller screens.
          </p>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  <th className="sticky left-0 z-10 bg-muted/40 px-4 py-3 text-left font-semibold">Benefit</th>
                  {levels.map((tier) => (
                    <th key={tier.id} className="whitespace-nowrap px-4 py-3 text-center font-semibold">
                      <div>{tier.name}</div>
                      <div className="text-xs font-normal text-muted-foreground">{dollars(tier.price)}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {benefitNames.map((name) => (
                  <tr key={name} className="border-b border-border last:border-0">
                    <td className="sticky left-0 z-10 bg-card px-4 py-2.5 font-medium">{name}</td>
                    {levels.map((tier) => {
                      const cell = matrix[tier.name]?.[name] ?? MATRIX_EXCLUDED;
                      const included = isMatrixIncluded(cell);
                      const isYes =
                        cell === MATRIX_INCLUDED || cell === "✓" || cell === "Y";
                      return (
                        <td
                          key={tier.id}
                          className="px-4 py-2.5 text-center text-muted-foreground"
                        >
                          {isYes ? (
                            <Check
                              className="mx-auto h-4 w-4 text-primary"
                              aria-label="Included"
                            />
                          ) : included ? (
                            <span className="font-medium text-foreground">{cell}</span>
                          ) : (
                            <span aria-label="Not included">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {event.sponsorAddOns.length > 0 && (
        <section className="mt-16">
          <h2 className="mb-2 text-center text-xl font-bold">Add-On Sponsorships</h2>
          <p className="mx-auto mb-6 max-w-2xl text-center text-sm text-muted-foreground">
            High-visibility one-offs layered on top of any sponsorship level. One of each — first come, first served.
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {event.sponsorAddOns.map((a) => {
              const avail = availabilityLabel({
                max: a.inventory,
                sold: a._count.purchases,
              });
              return (
                <div key={a.id} className="rounded-xl border border-border bg-card p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold">{a.name}</h3>
                    <span className="font-semibold text-primary">{dollars(a.price)}</span>
                  </div>
                  {a.description && <p className="mt-1 text-sm text-muted-foreground">{a.description}</p>}
                  {showAvailability && (
                    <p className="mt-2 text-xs">
                      {avail.soldOut ? (
                        <span className="font-semibold text-orange-500">Sold out</span>
                      ) : (
                        <span className="text-muted-foreground">{avail.text}</span>
                      )}
                    </p>
                  )}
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
