/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireRole } from '@/lib/auth';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  ClipboardList,
  Star,
  ArrowRight,
  HelpCircle,
  Eye,
  ShieldCheck,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Reviewer Help — ConferenceOS',
  robots: { index: false, follow: false },
};

export default async function ReviewerHelpPage() {
  await requireRole('reviewer');

  return (
    <div className="space-y-10 max-w-3xl mx-auto px-4 py-10">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
          <ClipboardList className="size-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Reviewer Guide
          </h1>
          <p className="text-sm text-muted-foreground">
            How to evaluate and score CFP submissions fairly
          </p>
        </div>
      </div>

      {/* Quick links */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">Your Tools</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <PortalCard
            href="#"
            icon={<Eye className="size-4" />}
            title="Review Queue (coming soon)"
            desc="Blind submissions assigned to you for scoring"
          />
          <PortalCard
            href="#"
            icon={<Star className="size-4" />}
            title="Scoring Criteria (coming soon)"
            desc="Relevance, clarity, credibility, and overall score"
          />
        </div>
      </section>

      {/* How scoring works */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground">How Scoring Works</h2>
        <Card>
          <CardContent className="pt-5 space-y-4 text-sm text-muted-foreground">
            <p>
              Each submission is scored on four criteria, each rated <strong className="text-foreground">1–5 stars</strong>:
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { label: 'Relevance', desc: 'How well the topic fits the conference themes and audience' },
                { label: 'Clarity', desc: 'Is the abstract well-written and the talk objective clear?' },
                { label: 'Speaker Credibility', desc: 'Does the bio suggest the speaker can deliver on the abstract?' },
                { label: 'Overall', desc: 'Your holistic impression — would you want to attend this talk?' },
              ].map((c) => (
                <div key={c.label} className="rounded-lg border bg-muted/30 p-3">
                  <p className="font-semibold text-foreground text-sm">{c.label}</p>
                  <p className="text-xs mt-1">{c.desc}</p>
                </div>
              ))}
            </div>
            <p>
              Reviews are <strong className="text-foreground">blind by default</strong> — speaker names and affiliations are hidden unless the organizer enables open review. Scores are averaged across reviewers. You can add optional written notes visible only to organizers.
            </p>
          </CardContent>
        </Card>
      </section>

      {/* Conflict of interest */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <ShieldCheck className="size-5 text-primary" />
          Conflict of Interest
        </h2>
        <Card>
          <CardContent className="pt-4 pb-4 text-sm text-muted-foreground">
            <p>
              If you recognize a submission as being from a colleague, competitor, or someone you have a personal relationship with, skip that submission and notify the organizer. Do not score submissions where you have a conflict of interest.
            </p>
          </CardContent>
        </Card>
      </section>

      {/* FAQ */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <HelpCircle className="size-5 text-primary" />
          FAQs
        </h2>
        <div className="space-y-3">
          <FaqItem
            q="How many submissions do I need to review?"
            a="The organizer sets the target. You'll see your progress in the review queue — aim to complete all assigned submissions before the CFP review deadline."
          />
          <FaqItem
            q="Can I change my score after submitting?"
            a="Yes. Open the submission again and update your scores at any time before the organizer closes the review window."
          />
          <FaqItem
            q="Will speakers see my individual scores?"
            a="No. Speakers only see aggregate acceptance/decline decisions, not individual reviewer scores or notes."
          />
          <FaqItem
            q="What if a submission is off-topic or clearly spam?"
            a="Give it a 1 on all criteria and add a note for the organizer. They can remove it from the queue."
          />
        </div>
      </section>

      <div className="pt-2 text-xs text-muted-foreground">
        Viewing as <Badge variant="outline" className="text-xs">reviewer</Badge>
        {' · '}
        <Link href="/help" className="underline hover:text-foreground">Help home</Link>
      </div>
    </div>
  );
}

function PortalCard({
  href,
  icon,
  title,
  desc,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <Link
      href={href}
      className="flex items-start gap-3 rounded-lg border bg-card p-4 hover:bg-muted/50 transition-colors group"
    >
      <span className="mt-0.5 text-primary">{icon}</span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
          {title}
        </p>
        <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>
      </div>
      <ArrowRight className="size-4 text-muted-foreground group-hover:text-primary shrink-0 mt-0.5 transition-colors" />
    </Link>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  return (
    <Card>
      <CardContent className="pt-4 pb-4">
        <p className="text-sm font-semibold text-foreground mb-1">{q}</p>
        <p className="text-xs text-muted-foreground">{a}</p>
      </CardContent>
    </Card>
  );
}
