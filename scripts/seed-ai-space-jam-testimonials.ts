/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Idempotent, event-scoped seeder for AI Space Jam UGC testimonials / social proof.
 *
 * Safety:
 *  - Operates ONLY on the `ai-space-jam` event (fails if it doesn't exist).
 *  - Clears ONLY that event's testimonials before reseeding — never a global deleteMany.
 *  - All content is ORIGINAL and FICTIONAL: invented people and invented orgs.
 *    No real brands, no real people, no copyrighted properties.
 *  - Avatars reuse the hand-directed painted portraits (public/avatars/space-jam)
 *    and hand-designed sponsor logos (public/sponsors/space-jam) that already
 *    dress the rest of the demo, so the social-proof row matches the speaker grid
 *    instead of showing DiceBear robots. The invented author names are kept; each
 *    is mapped to an existing asset (people → a non-speaker portrait so no face
 *    collides with a named speaker; orgs → a real sponsor logo). DiceBear stays
 *    only as a silent fallback for any testimonial added later without an asset.
 *
 * Run:
 *   DATABASE_URL="…" npx tsx scripts/seed-ai-space-jam-testimonials.ts
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

const prisma = createPrismaClient()
const SLUG = 'ai-space-jam'

// Fallback only — every seeded testimonial below carries an explicit `asset`.
const avatar = (seed: string) =>
  `https://api.dicebear.com/9.x/bottts/png?seed=${encodeURIComponent(seed)}`

type T = {
  authorName: string
  authorRole: string
  authorTitle: string
  quote: string
  rating: number
  isHighlighted?: boolean
  source: string
  media?: boolean
  /**
   * Local asset under public/ — a painted portrait (people) or a sponsor logo
   * (orgs). Used for both the avatar and, when `media` is set, the clip poster.
   */
  asset: string
}

const TESTIMONIALS: T[] = [
  {
    authorName: 'Vega Solari',
    authorRole: 'Attendee',
    authorTitle: 'Head of Operations, Orbital Logistics Collective',
    quote:
      "I've run events for a decade and never watched check-in, scheduling, and room changes handle themselves like this. The agent ops crew turned a 400-person day into something I could actually enjoy.",
    rating: 5,
    isHighlighted: true,
    source: 'attendee',
    media: true,
    asset: '/avatars/space-jam/nia-ostrom.webp',
  },
  {
    authorName: 'Caz Nebulon',
    authorRole: 'Attendee',
    authorTitle: 'Founder, Driftwave Robotics',
    quote:
      'Best two days of my year. The agentic workshops were hands-on, the hallway track was electric, and I left with three pilots already scoped. Rocket-worthy.',
    rating: 5,
    isHighlighted: true,
    source: 'attendee',
    asset: '/avatars/space-jam/grum-tock.webp',
  },
  {
    authorName: 'Mira Pulsar',
    authorRole: 'Attendee',
    authorTitle: 'AI Program Lead, Helios Foundry',
    quote:
      'The schedule adapted around me. When my first-choice session filled, the concierge agent had me rebooked and re-routed before I even asked. Small thing, huge difference.',
    rating: 5,
    source: 'attendee',
    media: true,
    asset: '/avatars/space-jam/vala-reyes.webp',
  },
  {
    authorName: 'Orin Vasquez',
    authorRole: 'Attendee',
    authorTitle: 'Staff Engineer, Lumen Drive',
    quote:
      'Loved the depth of the agent-orchestration track. Real architectures, real failure modes, no fluff. Already told my whole team to come next year.',
    rating: 4,
    source: 'attendee',
    asset: '/avatars/space-jam/sol-ferrier.webp',
  },
  {
    authorName: 'Dr. Sela Andromeda',
    authorRole: 'Speaker',
    authorTitle: 'Chief Scientist, Perihelion Labs',
    quote:
      'Speaking here was a joy — the crew handled AV, timing, and Q&A routing flawlessly. I could focus entirely on the talk. That never happens.',
    rating: 5,
    isHighlighted: true,
    source: 'attendee',
    asset: '/avatars/space-jam/tessa-quark.webp',
  },
  {
    authorName: 'Juno Castellan',
    authorRole: 'Speaker',
    authorTitle: 'VP Engineering, Zenith Cluster',
    quote:
      'The most well-run conference I have keynoted. Everything from green-room to stage was on rails, and the audience questions were genuinely sharp.',
    rating: 5,
    source: 'attendee',
    asset: '/avatars/space-jam/kip-halberd.webp',
  },
  {
    authorName: 'Mars Colonization Project',
    authorRole: 'Sponsor',
    authorTitle: 'Presenting Tier Sponsor',
    quote:
      'Our booth traffic doubled versus any event we sponsored last year, and the lead capture flowed straight into our CRM. Clear, measurable ROI — we are already in for next year.',
    rating: 5,
    isHighlighted: true,
    source: 'sponsor',
    media: true,
    asset: '/sponsors/space-jam/mars-colonization-project.svg',
  },
  {
    authorName: 'Andromeda Galaxy Chamber of Commerce',
    authorRole: 'Sponsor',
    authorTitle: 'Community Tier Sponsor',
    quote:
      'The organizers made sponsoring effortless — benefits delivered exactly as promised, and the audience was precisely who we wanted to reach. A genuinely great partner.',
    rating: 5,
    source: 'sponsor',
    asset: '/sponsors/space-jam/andromeda-galaxy-chamber-of-commerce.svg',
  },
  {
    authorName: 'Halcyon Propulsion Guild',
    authorRole: 'Sponsor',
    authorTitle: 'Silver Tier Sponsor',
    quote:
      'We tried a small package to test the waters and walked away with more qualified conversations than trade shows ten times the size. Upgrading our tier next cycle.',
    rating: 4,
    source: 'sponsor',
    asset: '/sponsors/space-jam/zenith-aerospace.svg',
  },
  {
    authorName: 'Pax Orbison',
    authorRole: 'Attendee',
    authorTitle: 'Product Lead, Meridian AI',
    quote:
      'What sold me: the whole event felt alive and responsive, like the venue itself was paying attention. If agents can run a conference this smoothly, I trust them with a lot more.',
    rating: 5,
    source: 'attendee',
    media: true,
    asset: '/avatars/space-jam/echo-lindqvist.webp',
  },
  {
    authorName: 'Lyra Fenn',
    authorRole: 'Attendee',
    authorTitle: 'Data Platform Manager, Northwind Signals',
    quote:
      'Great content, zero friction. Registration to recap, everything just worked. My only complaint is that I now expect every other event to be this good.',
    rating: 5,
    source: 'attendee',
    asset: '/avatars/space-jam/cyra-valles.webp',
  },
  {
    authorName: 'Rhea Solveig',
    authorRole: 'Partner',
    authorTitle: 'Director, Stellar Founders Network',
    quote:
      'We co-hosted a satellite meetup and the coordination was seamless. Shared attendee flows, synced schedules, one point of truth. Exactly how partnerships should feel.',
    rating: 5,
    source: 'import',
    asset: '/avatars/space-jam/gia-rille.webp',
  },
]

async function main() {
  const seedBatch = makeSeedBatch("seed-ai-space-jam-testimonials")
  console.log(
    `seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`,
  )
  const event = await prisma.event.findUnique({ where: { slug: SLUG } })
  if (!event) {
    throw new Error(
      `Event "${SLUG}" not found in this database. Seed the event first (scripts/seed-ai-space-jam.ts).`,
    )
  }

  // Space theme: rockets instead of stars.
  await prisma.event.update({
    where: { id: event.id },
    data: { reviewIcon: 'rocket' },
  })

  // Idempotent: clear ONLY this event's testimonials, then repopulate.
  const cleared = await prisma.eventTestimonial.deleteMany({
    where: { eventId: event.id },
  })

  let n = 0
  for (const t of TESTIMONIALS) {
    await prisma.eventTestimonial.create({
      data: {
        eventId: event.id,
        authorName: t.authorName,
        authorRole: t.authorRole,
        authorTitle: t.authorTitle,
        avatarUrl: t.asset ?? avatar(t.authorName),
        quote: t.quote,
        rating: t.rating,
        isHighlighted: t.isHighlighted ?? false,
        status: 'APPROVED',
        source: t.source,
        ...(t.media
          ? { mediaUrl: t.asset ?? avatar(t.authorName), mediaType: 'image' }
          : {}),
      },
    })
    n++
  }

  console.log(
    `AI Space Jam testimonials: cleared ${cleared.count}, inserted ${n} (reviewIcon=rocket).`,
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
