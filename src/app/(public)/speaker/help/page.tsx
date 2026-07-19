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
  Mic,
  Upload,
  User,
  Calendar,
  Mail,
  ArrowRight,
  HelpCircle,
  CheckCircle2,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Speaker Help — ConferenceOS',
  robots: { index: false, follow: false },
};

export default async function SpeakerHelpPage() {
  await requireRole('speaker');

  return (
    <div className="space-y-10 max-w-3xl mx-auto px-4 py-10">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
          <Mic className="size-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Speaker Guide
          </h1>
          <p className="text-sm text-muted-foreground">
            Everything you need to know as a ConferenceOS speaker
          </p>
        </div>
      </div>

      {/* Quick links */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">Your Portal</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <PortalCard
            href="#"
            icon={<User className="size-4" />}
            title="Speaker Dashboard (coming soon)"
            desc="Your accepted sessions, bio, headshot, and travel details"
          />
          <PortalCard
            href="#"
            icon={<Upload className="size-4" />}
            title="Upload Slides (coming soon)"
            desc="Submit your slide deck before the deadline"
          />
          <PortalCard
            href="#"
            icon={<Calendar className="size-4" />}
            title="Your Schedule (coming soon)"
            desc="Session times, rooms, and AV requirements"
          />
          <PortalCard
            href="#"
            icon={<Mail className="size-4" />}
            title="Communications (coming soon)"
            desc="Logistics emails and deadline reminders from the organizer"
          />
        </div>
      </section>

      {/* Speaker checklist */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground">Pre-Event Checklist</h2>
        <Card>
          <CardContent className="pt-5 space-y-3">
            {[
              'Confirm your session details (title, abstract, format)',
              'Upload a current headshot and short bio',
              'Submit your slide deck at least 48 hours before your talk',
              'Review your room assignment and AV needs',
              'Check the speaker communication timeline in your portal',
              'Arrive at your room 15 minutes before your session',
            ].map((item) => (
              <div key={item} className="flex items-start gap-3 text-sm">
                <CheckCircle2 className="size-4 text-primary mt-0.5 shrink-0" />
                <span className="text-foreground">{item}</span>
              </div>
            ))}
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
            q="How do I update my bio or headshot?"
            a="Go to your Speaker Dashboard → Profile. Changes are reflected on the public speakers page immediately."
          />
          <FaqItem
            q="What slide format should I use?"
            a="16:9 aspect ratio preferred. PDF, PPTX, or Keynote are all accepted. Max 100 MB."
          />
          <FaqItem
            q="Will my talk be recorded?"
            a="Recording policy varies by event. Check your session details or the confirmation email from the organizer."
          />
          <FaqItem
            q="I need to change my session time — who do I contact?"
            a="Reply to any organizer communication email, or use the messaging feature in your speaker portal once it's live."
          />
          <FaqItem
            q="What AV equipment is available?"
            a="Most rooms have a projector or large display, HDMI/USB-C adapters, and a lapel or handheld mic. Room-specific details are in your schedule."
          />
        </div>
      </section>

      {/* Role badge */}
      <div className="pt-2 text-xs text-muted-foreground">
        Viewing as <Badge variant="secondary" className="text-xs">speaker</Badge>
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
