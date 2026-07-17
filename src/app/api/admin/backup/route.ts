import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";

export async function POST(req: NextRequest) {
  try {
    await requireRole(["admin"]);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { eventId } = await req.json();
  if (!eventId) {
    return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      ticketTypes: {
        select: {
          name: true,
          description: true,
          price: true,
          quantity: true,
          isScholarship: true,
          isComped: true,
          isVirtual: true,
        },
      },
      tracks: {
        select: {
          name: true,
          description: true,
          color: true,
          room: { select: { name: true } },
        },
      },
      sessions: {
        select: {
          title: true,
          description: true,
          speakerName: true,
          speakerBio: true,
          startTime: true,
          endTime: true,
          sessionType: true,
          isPublished: true,
          room: { select: { name: true } },
          track: { select: { name: true } },
        },
      },
      faqItems: {
        select: {
          question: true,
          answer: true,
          category: true,
          isPublished: true,
          displayOrder: true,
        },
      },
      sponsors: {
        select: {
          sponsor: {
            select: { companyName: true, website: true, logoUrl: true },
          },
          tier: {
            select: { name: true, price: true, benefits: true },
          },
          boothNumber: true,
          boothLocation: true,
        },
      },
      customPolicies: {
        select: {
          title: true,
          body: true,
          isPublished: true,
          displayOrder: true,
        },
      },
      venue: {
        select: {
          name: true,
          address: true,
          city: true,
          state: true,
          zip: true,
          country: true,
          website: true,
          rooms: {
            select: {
              name: true,
              capacity: true,
              roomType: true,
              floor: true,
            },
          },
        },
      },
    },
  });

  if (!event) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  // Strip sensitive fields, build config-only export
  const backup = {
    exportedAt: new Date().toISOString(),
    exportVersion: "1.0",
    event: {
      name: event.name,
      slug: event.slug,
      description: event.description,
      startDate: event.startDate,
      endDate: event.endDate,
      status: event.status,
      eventFormat: event.eventFormat,
      totalCapacity: event.totalCapacity,
      websiteUrl: event.websiteUrl,
      hashtag: event.hashtag,
      cfpOpen: event.cfpOpen,
      cfpCloseDate: event.cfpCloseDate,
      scholarshipOpen: event.scholarshipOpen,
      ticketSaleOpen: event.ticketSaleOpen,
      networkingEnabled: event.networkingEnabled,
      agentEnabled: event.agentEnabled,
      agentName: event.agentName,
      agentContext: event.agentContext,
      codeOfConduct: event.codeOfConduct,
      refundPolicy: event.refundPolicy,
      privacyPolicy: event.privacyPolicy,
      photoPolicy: event.photoPolicy,
      accessibilityPolicy: event.accessibilityPolicy,
      ssoEnabled: event.ssoEnabled,
      ssoProvider: event.ssoProvider,
      ssoDomain: event.ssoDomain,
      logoUrl: event.logoUrl,
      iconUrl: event.iconUrl,
    },
    venue: event.venue,
    ticketTypes: event.ticketTypes,
    tracks: event.tracks,
    sessions: event.sessions,
    faqItems: event.faqItems,
    sponsors: event.sponsors,
    policies: event.customPolicies,
  };

  return NextResponse.json(backup);
}
