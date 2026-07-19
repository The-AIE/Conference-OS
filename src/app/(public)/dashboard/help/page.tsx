/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import {
  HelpCircle,
  Ticket,
  Calendar,
  Mic2,
  QrCode,
  ArrowRight,
  User,
} from 'lucide-react';

export const metadata = {
  title: 'Attendee Help — ConferenceOS',
  robots: { index: false, follow: false },
};

/**
 * General attendee / signed-out help page.
 * No requireRole — accessible to anyone who lands on /dashboard/help
 * (the fallback destination from /help for attendees and guests).
 */
export default function AttendeeHelpPage() {
  return (
    <div className="space-y-10 max-w-3xl mx-auto px-4 py-10">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
          <HelpCircle className="size-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Attendee Guide
          </h1>
          <p className="text-sm text-muted-foreground">
            How to register, find sessions, and make the most of the event
          </p>
        </div>
      </div>

      {/* Common tasks */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">Common Tasks</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <TaskCard
            icon={<Ticket className="size-4" />}
            title="Register / Buy a Ticket"
            desc="Find the event page and click Tickets to purchase your pass"
          />
          <TaskCard
            icon={<Calendar className="size-4" />}
            title="View the Schedule"
            desc="Browse sessions by track, time, or speaker on the event Schedule page"
          />
          <TaskCard
            icon={<Mic2 className="size-4" />}
            title="Submit a Talk (CFP)"
            desc="Open the CFP page on the event site to submit a speaker proposal"
          />
          <TaskCard
            icon={<QrCode className="size-4" />}
            title="Check In"
            desc="Show your QR code (in your confirmation email) at the registration desk"
          />
          <TaskCard
            icon={<User className="size-4" />}
            title="Manage Your Profile"
            desc="Update your name, photo, and notification preferences in your account"
          />
        </div>
      </section>

      {/* FAQ */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <HelpCircle className="size-5 text-primary" />
          FAQs
        </h2>
        <div className="space-y-3">
          <FaqItem
            q="Where is my ticket / QR code?"
            a="Your confirmation email contains your ticket QR code. You can also find it under your account profile after signing in."
          />
          <FaqItem
            q="Can I get a refund?"
            a="Refund policies are set by the event organizer. Check the event's Policies page or contact the organizer directly."
          />
          <FaqItem
            q="How do I transfer my ticket to someone else?"
            a="Ticket transfers are handled by the organizer. Contact them via the event site's contact page."
          />
          <FaqItem
            q="I registered but can't sign in"
            a="Make sure you're using the same email address you registered with. Use 'Forgot password' on the sign-in page if needed."
          />
          <FaqItem
            q="How do I submit a talk?"
            a="Go to the event page and click 'CFP' in the navigation. The call for papers wizard will guide you through the submission."
          />
          <FaqItem
            q="Is there a mobile app?"
            a="ConferenceOS is fully mobile-responsive — add the event page to your home screen for an app-like experience. A native app is on the roadmap."
          />
        </div>
      </section>

      {/* Other roles */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">Are You a Speaker or Sponsor?</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Link
            href="/speaker/help"
            className="flex items-center justify-between rounded-lg border bg-card p-4 hover:bg-muted/50 transition-colors group"
          >
            <span className="text-sm font-medium text-foreground group-hover:text-primary transition-colors">
              Speaker Guide →
            </span>
            <ArrowRight className="size-4 text-muted-foreground group-hover:text-primary transition-colors" />
          </Link>
          <Link
            href="/sponsor/help"
            className="flex items-center justify-between rounded-lg border bg-card p-4 hover:bg-muted/50 transition-colors group"
          >
            <span className="text-sm font-medium text-foreground group-hover:text-primary transition-colors">
              Sponsor Guide →
            </span>
            <ArrowRight className="size-4 text-muted-foreground group-hover:text-primary transition-colors" />
          </Link>
        </div>
      </section>
    </div>
  );
}

function TaskCard({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border bg-card p-4">
      <span className="mt-0.5 text-primary">{icon}</span>
      <div>
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>
      </div>
    </div>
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
