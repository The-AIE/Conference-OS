/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Idempotent, event-scoped seeder for AI Space Jam whole-conference reviews
 * (EventReview) — attendee ratings of the overall event, distinct from
 * per-session SessionReview and from curated EventTestimonial social proof.
 *
 * Safety:
 *  - Operates ONLY on the `ai-space-jam` event (fails if absent).
 *  - Clears ONLY that event's EventReview rows before reseeding.
 *  - All content is ORIGINAL / FICTIONAL. No real people or brands.
 *
 * Run:
 *   DATABASE_URL="…" npx tsx scripts/seed-ai-space-jam-event-reviews.ts
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

const prisma = createPrismaClient()
const SLUG = 'ai-space-jam'

type R = {
  attendeeName: string
  rating: number // overall 1-5
  npsScore: number // 0-10
  comment: string
  isHighlighted?: boolean
}

const REVIEWS: R[] = [
  {
    attendeeName: 'Nova Brightwater',
    rating: 5,
    npsScore: 10,
    comment:
      'Best-run conference I have attended in years. Check-in took under a minute, the schedule adapted to me, and every room started on time. Whatever the ops crew is doing, bottle it.',
    isHighlighted: true,
  },
  {
    attendeeName: 'Emin Castellan',
    rating: 5,
    npsScore: 10,
    comment:
      'Two days that actually respected my time. The content was deep, the hallway track was electric, and I left with a concrete plan instead of a tote bag of flyers.',
    isHighlighted: true,
  },
  {
    attendeeName: 'Priya Solavant',
    rating: 5,
    npsScore: 9,
    comment:
      'The agent-run logistics were invisible in the best way — nothing broke, nothing lagged. That is the whole pitch of this event and they lived it.',
    isHighlighted: true,
  },
  {
    attendeeName: 'Dario Fenn',
    rating: 4,
    npsScore: 9,
    comment:
      'Fantastic speakers and a genuinely useful workshop track. Only wish there were more seats in the popular labs — a good problem to have.',
  },
  {
    attendeeName: 'Yuki Marlowe',
    rating: 5,
    npsScore: 10,
    comment:
      'Networking was effortless. The concierge recommendations actually matched my interests and I met three people I will keep working with.',
    isHighlighted: true,
  },
  {
    attendeeName: 'Grace Odiambo',
    rating: 4,
    npsScore: 8,
    comment:
      'Really strong overall. Venue was easy to navigate and the food lines moved fast. A couple of sessions ran a bit dense, but the quality was consistently high.',
  },
  {
    attendeeName: 'Tomas Vireo',
    rating: 5,
    npsScore: 9,
    comment:
      'I came skeptical about the "agents run the event" theme and left convinced. The whole experience felt responsive and alive.',
  },
  {
    attendeeName: 'Selin Aritz',
    rating: 5,
    npsScore: 10,
    comment:
      'Every detail was considered — signage, timing, the app, the recap. It felt premium without feeling corporate. I am already planning to bring my team next year.',
  },
  {
    attendeeName: 'Ravi Chandrasar',
    rating: 4,
    npsScore: 8,
    comment:
      'Excellent value. The mix of hard engineering talks and strategy sessions was well balanced. Would love an even bigger expo floor next time.',
  },
  {
    attendeeName: 'Hale Bergström',
    rating: 3,
    npsScore: 7,
    comment:
      'Good event with real substance. A few of the intro sessions overlapped in content, and one room ran warm, but the organizers were responsive when I flagged it.',
  },
  {
    attendeeName: 'Imani Okafor',
    rating: 5,
    npsScore: 10,
    comment:
      'The scholarship program got me in the door and the experience exceeded every expectation. Inclusive, well-run, and genuinely inspiring.',
    isHighlighted: true,
  },
  {
    attendeeName: 'Bruno Kessler',
    rating: 5,
    npsScore: 9,
    comment:
      'Clean registration, clear schedule, zero friction from arrival to recap. This is how every conference should feel.',
  },
  {
    attendeeName: 'Aiko Tanager',
    rating: 4,
    npsScore: 8,
    comment:
      'Loved the depth of the Mission Control track. Practical, honest about failure modes, no hype. Came away with things I can use Monday morning.',
  },
  {
    attendeeName: 'Cormac Wren',
    rating: 5,
    npsScore: 10,
    comment:
      'Worth every minute and every dollar. The energy was incredible and the organizers clearly sweat the details. Count me in for next year.',
  },
  {
    attendeeName: 'Lucia Fernandes',
    rating: 4,
    npsScore: 9,
    comment:
      'A polished, welcoming event with sharp content. The workshops alone justified the trip. Minor line at coffee, major payoff everywhere else.',
  },
]

async function main() {
  const seedBatch = makeSeedBatch("seed-ai-space-jam-event-reviews")
  console.log(
    `seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`,
  )
  const event = await prisma.event.findUnique({ where: { slug: SLUG } })
  if (!event) throw new Error(`Event "${SLUG}" not found.`)

  const cleared = await prisma.eventReview.deleteMany({
    where: { eventId: event.id },
  })

  let n = 0
  for (const r of REVIEWS) {
    await prisma.eventReview.create({
      data: {
        eventId: event.id,
        rating: r.rating,
        npsScore: r.npsScore,
        comment: r.comment,
        attendeeName: r.attendeeName,
        status: 'APPROVED',
        isHighlighted: r.isHighlighted ?? false,
        source: 'WEB',
      },
    })
    n++
  }

  const avg = (REVIEWS.reduce((s, r) => s + r.rating, 0) / REVIEWS.length).toFixed(
    2,
  )
  console.log(
    `AI Space Jam event reviews: cleared ${cleared.count}, inserted ${n} (avg rating ${avg}, all APPROVED).`,
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
