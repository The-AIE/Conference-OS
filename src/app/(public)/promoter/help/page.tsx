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
  BarChart2,
  ArrowRight,
  HelpCircle,
  TrendingUp,
  Download,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Promoter Help — ConferenceOS',
  robots: { index: false, follow: false },
};

export default async function PromoterHelpPage() {
  await requireRole('promoter');

  return (
    <div className="space-y-10 max-w-3xl mx-auto px-4 py-10">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
          <BarChart2 className="size-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Promoter Guide
          </h1>
          <p className="text-sm text-muted-foreground">
            Access and share event analytics reports
          </p>
        </div>
      </div>

      {/* Quick links */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">Your Tools</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <PortalCard
            href="#"
            icon={<TrendingUp className="size-4" />}
            title="Analytics Reports (coming soon)"
            desc="Traffic, registrations, and engagement data"
          />
          <PortalCard
            href="#"
            icon={<Download className="size-4" />}
            title="Export Data (coming soon)"
            desc="Download reports as CSV for external use"
          />
        </div>
      </section>

      {/* What you can see */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground">What You Can Access</h2>
        <Card>
          <CardContent className="pt-5 space-y-3 text-sm text-muted-foreground">
            <p>As a promoter, you have <strong className="text-foreground">read-only</strong> access to event analytics reports. You cannot modify event settings or attendee data.</p>
            <div className="space-y-2">
              {[
                'Registration counts and trends over time',
                'Traffic sources and UTM campaign attribution',
                'Ticket type breakdown and revenue summary',
                'Attendee geography and demographics (aggregate only)',
                'Session popularity and schedule engagement',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2">
                  <span className="text-primary mt-0.5">•</span>
                  <span>{item}</span>
                </div>
              ))}
            </div>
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
            q="Can I share reports externally?"
            a="Reports can be exported as CSV. Shareable report links are coming soon. Ask the organizer to generate a shareable link in the meantime."
          />
          <FaqItem
            q="How often is data updated?"
            a="Registration and traffic data updates in near real-time. Report aggregates refresh every 15 minutes."
          />
          <FaqItem
            q="Can I see individual attendee details?"
            a="No. The promoter role sees only aggregate data. Individual attendee PII is accessible only to admins."
          />
        </div>
      </section>

      <div className="pt-2 text-xs text-muted-foreground">
        Viewing as <Badge variant="outline" className="text-xs">promoter</Badge>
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
