/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Space Jam demo newsroom.
 *
 * `Post` is a SITE-level model, not event-scoped — the homepage News band and
 * /news read it directly — so this is its own seeder rather than a block
 * inside seed-ai-space-jam.ts. Reseeding the event should not churn site
 * copy, and reseeding the newsroom should not touch the event.
 *
 * Every post below is fictional and deliberately in-world: the demo exists so
 * a prospective organizer can click through a site that feels alive, and a
 * newsroom full of "Lorem ipsum" or "Sample Post 1" undoes that in one glance.
 * The voice is the same practitioners-not-panelists register as the rest of
 * the Space Jam content — dry, specific, occasionally funny about the fact
 * that the venue is a space station.
 *
 * Idempotent: upserts by slug, so it can run repeatedly. It never deletes
 * posts it does not own, so an organizer's real drafts survive a reseed.
 *
 * Usage (operator-run):
 *   DATABASE_URL="..." npx tsx scripts/seed-space-jam-news.ts
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

const prisma = createPrismaClient();

/** Body copy is sanitized HTML — see Post.body. */
type NewsSeed = {
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  authorName: string;
  /** Days before "now" this was published, so the feed always looks current. */
  daysAgo: number;
  body: string;
};

const NEWS: NewsSeed[] = [
  {
    slug: "schedule-is-live-and-yes-there-are-two-tracks-in-a-cargo-bay",
    title: "The schedule is live, and yes, two tracks are in a cargo bay",
    excerpt:
      "Thirty-four sessions across six tracks. We are not going to pretend the room sizes are normal.",
    category: "Announcement",
    authorName: "Programme Desk",
    daysAgo: 3,
    body: `<p>The full AI Space Jam schedule is published. Thirty-four sessions, six tracks, two days, and a venue that was not designed with breakout rooms in mind.</p>
<p>A few things worth knowing before you plan your day:</p>
<ul>
<li><strong>Cargo Bay A and B are real rooms.</strong> They seat forty and sixty. When we say a session is full, it is full — there is no back wall to stand against, because the back wall is a bulkhead.</li>
<li><strong>The corridors are the hallway track.</strong> This is not a metaphor. Please do not conduct a design review in front of a hatch.</li>
<li><strong>Everything is recorded.</strong> If two sessions you want collide, take the one where you will ask a question, and watch the other later.</li>
</ul>
<p>Session pages are open now. Add what you want to your plan and we will send you a reminder before each one starts.</p>`,
  },
  {
    slug: "why-we-cap-workshops-at-twelve-people",
    title: "Why we cap workshops at twelve people",
    excerpt:
      "Every year someone asks us to raise the cap. Here is the arithmetic we keep coming back to.",
    category: "Behind the scenes",
    authorName: "Programme Desk",
    daysAgo: 9,
    body: `<p>We get this question in the first week of registration, every single year: could the workshops take twenty-five instead of twelve?</p>
<p>They could. They would also stop working.</p>
<p>A workshop is not a talk with exercises bolted on. It is a room where the instructor can reach every participant inside a ninety-minute block. At twelve, an instructor gets to each person roughly three times — enough to catch someone who is quietly stuck. At twenty-five, that number goes to about one, and "quietly stuck" becomes "left without saying anything."</p>
<p>So the cap stays. What we <em>can</em> do is run the popular ones twice, which is why three workshops appear on both days this year.</p>
<p>If a workshop you want is full, join the waitlist rather than emailing us — the waitlist is how we decide what to repeat.</p>`,
  },
  {
    slug: "the-agents-are-running-check-in-again",
    title: "The agents are running check-in again (and what broke last time)",
    excerpt:
      "Autonomous check-in handled 94% of arrivals last year. This is an honest account of the other 6%.",
    category: "Operations",
    authorName: "Ops Desk",
    daysAgo: 16,
    body: `<p>Check-in, badge printing, and the wayfinding kiosks are agent-run again this year. Registration desk humans are present, and their job is the interesting cases rather than the queue.</p>
<p>Since we are asking you to trust the thing, here is what went wrong last time.</p>
<h3>What worked</h3>
<p>Ninety-four percent of arrivals went from door to badge without speaking to anyone. Median time was under forty seconds. Nobody stood in a line long enough to get annoyed about it.</p>
<h3>What did not</h3>
<p>The remaining six percent clustered into three failure modes, and only one of them was interesting:</p>
<ul>
<li><strong>Name mismatches</strong> between the ticket and the ID — mostly people who registered through an employer. Boring, expected, handled by a human in about a minute.</li>
<li><strong>Late transfers.</strong> Tickets reassigned within an hour of arrival were not always reflected at the kiosk. That one was ours, and it is fixed.</li>
<li><strong>The genuinely interesting one:</strong> the agent kept confidently routing people to a room that had been repurposed the night before. It had no way to know. It does now — room changes propagate to wayfinding within thirty seconds.</li>
</ul>
<p>We would rather publish this than let you discover it at the door.</p>`,
  },
  {
    slug: "cfp-results-what-the-reviewers-actually-rewarded",
    title: "CFP results: what the reviewers actually rewarded",
    excerpt:
      "Two hundred and eleven proposals, thirty-four slots. The pattern in the accepted set is not subtle.",
    category: "Programme",
    authorName: "Review Committee",
    daysAgo: 27,
    body: `<p>Two hundred and eleven proposals came in. Thirty-four made it. If you were not selected, that is a nine-in-ten outcome and says very little about your work.</p>
<p>What we can tell you is what the accepted set has in common, because the pattern was consistent enough to be worth writing down.</p>
<p><strong>Accepted talks named a specific failure.</strong> Not "lessons learned from our migration" but "the migration that took the scheduler down for six hours, and the assumption that caused it." Reviewers scored specificity higher than seniority, every time.</p>
<p><strong>Accepted talks had a number in the abstract.</strong> Not a vanity number. A number that constrained the problem: how many nodes, how much power budget, how many minutes of crew time.</p>
<p><strong>Rejected talks were often good talks aimed at the wrong room.</strong> A genuinely excellent introduction to a topic will lose here to a mediocre deep dive, because this audience has already read the introduction.</p>
<p>The CFP for next year opens the week after we close. Same reviewers, same bias toward the specific.</p>`,
  },
  {
    slug: "travel-notes-you-cannot-bring-that-aboard",
    title: "Travel notes: you cannot bring that aboard",
    excerpt:
      "Mass budget, power adapters, and a short list of things that will not survive the manifest.",
    category: "Logistics",
    authorName: "Ops Desk",
    daysAgo: 34,
    body: `<p>Most conference travel advice is about airport transfers. Ours is about mass.</p>
<p><strong>You get seven kilograms.</strong> That is the personal allowance, and it includes whatever you are wearing on the way up. People consistently underestimate laptop chargers and overestimate how much they will read.</p>
<p><strong>Power is 28V DC.</strong> Bring the adapter. There are loaners at the ops desk, but there are fewer loaners than attendees, and this is the single most common thing people forget.</p>
<p><strong>Things that will not make the manifest:</strong> pressurized cans of anything, powdered supplements in unmarked containers, and — this comes up more than you would think — potted plants. We are sympathetic. The answer is still no.</p>
<p><strong>Things you should bring:</strong> a paper notebook, because tablets are competing for the same charging capacity as everything else, and it is genuinely nice to take notes without a battery percentage in your peripheral vision.</p>
<p>Full logistics packet goes out to registered attendees two weeks before the doors open.</p>`,
  },
  {
    slug: "scholarship-round-closed-forty-two-seats",
    title: "Scholarship round closed: forty-two seats",
    excerpt:
      "Funded by the sponsor pool and a chunk of ticket revenue. Here is how the seats were allocated.",
    category: "Community",
    authorName: "Community Desk",
    daysAgo: 41,
    body: `<p>The scholarship round is closed. Forty-two seats went out, funded jointly by the sponsor pool and a fixed slice of general ticket revenue.</p>
<p>How they were allocated, since we think this should be public:</p>
<ul>
<li><strong>Eighteen</strong> to applicants whose employers do not fund conference travel.</li>
<li><strong>Fourteen</strong> through partner organizations, who nominate from their own communities — they know their people better than a form does.</li>
<li><strong>Ten</strong> to first-time attendees who have never been to a conference in this field at all.</li>
</ul>
<p>Every scholarship includes the ticket, the workshop of your choice, and the travel grant. It is not a discount code; it is a seat.</p>
<p>If you did not get one this round, the fund grows with sponsorship, and the next round opens alongside the CFP.</p>`,
  },
];

async function main() {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  const seedBatch = makeSeedBatch("seed-space-jam-news");
  console.log("\n📰 Space Jam newsroom…");
  console.log(
    `   seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`
  );

  for (const post of NEWS) {
    const publishedAt = new Date(now - post.daysAgo * day);
    const data = {
      title: post.title,
      excerpt: post.excerpt,
      body: post.body,
      category: post.category,
      authorName: post.authorName,
      status: "PUBLISHED" as const,
      publishedAt,
    };

    await prisma.post.upsert({
      where: { slug: post.slug },
      update: data,
      create: { slug: post.slug, ...data },
    });
    console.log(`   + ${post.title}`);
  }

  const published = await prisma.post.count({ where: { status: "PUBLISHED" } });
  console.log(`\n   published posts in the database: ${published}\n`);
}

main()
  .catch((err) => {
    console.error("\n💥 News seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
