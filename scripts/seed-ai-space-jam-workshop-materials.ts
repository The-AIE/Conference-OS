/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Idempotent, event-scoped seeder for AI Space Jam workshop materials.
 *
 * Demonstrates the gating model: each workshop has a PUBLIC prerequisite
 * (isGated=false, description always live) plus GATED handouts/slides/datasets
 * (isGated=true, unlocked only for ticket holders).
 *
 * Safety:
 *  - Operates ONLY on the three `ai-space-jam` WORKSHOP sessions, matched by title.
 *  - Clears ONLY those sessions' materials before reseeding.
 *  - All content is ORIGINAL / FICTIONAL. URLs point at the event's own
 *    (fictional) site paths — no real files, no third-party/copyrighted assets.
 *
 * Run:
 *   DATABASE_URL="…" npx tsx scripts/seed-ai-space-jam-workshop-materials.ts
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

const prisma = createPrismaClient()
const SLUG = 'ai-space-jam'

type Mat = {
  title: string
  description: string
  url: string
  kind: string
  isGated: boolean
  displayOrder: number
}

const MATERIALS: Record<string, Mat[]> = {
  'Workshop: Build a Check-In Agent Loop (Simulated)': [
    {
      title: 'Before you arrive: laptop + accounts checklist',
      description:
        'What to install and set up so you can start building in the first five minutes. Free to read for everyone.',
      url: 'https://ai-space-jam.example/workshops/checkin-loop/prereqs',
      kind: 'prereq',
      isGated: false,
      displayOrder: 0,
    },
    {
      title: 'Workshop handout — the check-in loop, step by step',
      description: 'The full guided lab handout (ticket holders only).',
      url: 'https://ai-space-jam.example/workshops/checkin-loop/handout.pdf',
      kind: 'handout',
      isGated: true,
      displayOrder: 1,
    },
    {
      title: 'Slide deck',
      description: 'Presenter slides with the reference architecture diagrams.',
      url: 'https://ai-space-jam.example/workshops/checkin-loop/slides.pdf',
      kind: 'slides',
      isGated: true,
      displayOrder: 2,
    },
    {
      title: 'Simulated attendee dataset (synthetic)',
      description: 'A synthetic check-in stream to run the loop against.',
      url: 'https://ai-space-jam.example/workshops/checkin-loop/attendees.synthetic.json',
      kind: 'dataset',
      isGated: true,
      displayOrder: 3,
    },
  ],
  'Workshop: Day-Of Logistics Anomaly Hunting': [
    {
      title: 'Primer: what counts as a day-of anomaly',
      description:
        'A short public primer on the anomaly categories we will hunt. Read this first.',
      url: 'https://ai-space-jam.example/workshops/anomaly-hunting/primer',
      kind: 'prereq',
      isGated: false,
      displayOrder: 0,
    },
    {
      title: 'Lab handout — anomaly hunting playbook',
      description: 'Step-by-step playbook for the hands-on lab (ticket holders only).',
      url: 'https://ai-space-jam.example/workshops/anomaly-hunting/handout.pdf',
      kind: 'handout',
      isGated: true,
      displayOrder: 1,
    },
    {
      title: 'Synthetic floor-telemetry dataset',
      description: 'Fabricated venue telemetry with injected anomalies to find.',
      url: 'https://ai-space-jam.example/workshops/anomaly-hunting/telemetry.synthetic.csv',
      kind: 'dataset',
      isGated: true,
      displayOrder: 2,
    },
  ],
  'Workshop: Design a Robo-Concierge Handoff': [
    {
      title: 'Read-ahead: guest intents & escalation trees',
      description:
        'Public read-ahead so everyone starts on the same page. No ticket needed.',
      url: 'https://ai-space-jam.example/workshops/concierge-handoff/read-ahead',
      kind: 'prereq',
      isGated: false,
      displayOrder: 0,
    },
    {
      title: 'Workshop handout — designing the human veto point',
      description: 'The design lab handout with worksheets (ticket holders only).',
      url: 'https://ai-space-jam.example/workshops/concierge-handoff/handout.pdf',
      kind: 'handout',
      isGated: true,
      displayOrder: 1,
    },
    {
      title: 'Escalation-tree template',
      description: 'A starter template you will fill in during the lab.',
      url: 'https://ai-space-jam.example/workshops/concierge-handoff/escalation-template',
      kind: 'link',
      isGated: true,
      displayOrder: 2,
    },
  ],
}

async function main() {
  const seedBatch = makeSeedBatch("seed-ai-space-jam-workshop-materials")
  console.log(
    `seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`,
  )
  const event = await prisma.event.findUnique({ where: { slug: SLUG } })
  if (!event) throw new Error(`Event "${SLUG}" not found.`)

  const sessions = await prisma.session.findMany({
    where: { eventId: event.id, title: { in: Object.keys(MATERIALS) } },
    select: { id: true, title: true },
  })

  let cleared = 0
  let inserted = 0
  for (const s of sessions) {
    const mats = MATERIALS[s.title]
    if (!mats) continue
    const del = await prisma.workshopMaterial.deleteMany({
      where: { sessionId: s.id },
    })
    cleared += del.count
    for (const m of mats) {
      await prisma.workshopMaterial.create({ data: { sessionId: s.id, seedBatch, ...m } })
      inserted++
    }
  }

  const missing = Object.keys(MATERIALS).filter(
    (t) => !sessions.some((s) => s.title === t),
  )
  console.log(
    `Workshop materials: matched ${sessions.length}/3 sessions, cleared ${cleared}, inserted ${inserted}.` +
      (missing.length ? ` MISSING sessions: ${missing.join(' | ')}` : ''),
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
