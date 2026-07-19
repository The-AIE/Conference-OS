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
  Award,
  Image,
  Users,
  ArrowRight,
  HelpCircle,
  UploadCloud,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Sponsor Help — ConferenceOS',
  robots: { index: false, follow: false },
};

export default async function SponsorHelpPage() {
  await requireRole('sponsor');

  return (
    <div className="space-y-10 max-w-3xl mx-auto px-4 py-10">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
          <Award className="size-5 text-primary-foreground" />
        </div>
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
            Sponsor Guide
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage your sponsorship assets and booth details
          </p>
        </div>
      </div>

      {/* Quick links */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-foreground">Your Portal</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <PortalCard
            href="#"
            icon={<UploadCloud className="size-4" />}
            title="Upload Assets (coming soon)"
            desc="Logo, booth graphics, and promotional materials"
          />
          <PortalCard
            href="#"
            icon={<Image className="size-4" />}
            title="Booth Details (coming soon)"
            desc="Booth location, size, and setup instructions"
          />
          <PortalCard
            href="#"
            icon={<Users className="size-4" />}
            title="Lead Scans (coming soon)"
            desc="Attendees who visited your booth or scanned your QR"
          />
        </div>
      </section>

      {/* Asset requirements */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-foreground">Asset Requirements</h2>
        <Card>
          <CardContent className="pt-5">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="pb-3 text-left font-semibold text-foreground">Asset</th>
                    <th className="pb-3 text-left font-semibold text-foreground">Format</th>
                    <th className="pb-3 text-left font-semibold text-foreground">Size</th>
                  </tr>
                </thead>
                <tbody className="divide-y text-muted-foreground">
                  <tr>
                    <td className="py-2.5 font-medium text-foreground">Logo (light bg)</td>
                    <td className="py-2.5">PNG or SVG</td>
                    <td className="py-2.5">Min 400px wide</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 font-medium text-foreground">Logo (dark bg)</td>
                    <td className="py-2.5">PNG or SVG</td>
                    <td className="py-2.5">Min 400px wide</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 font-medium text-foreground">Booth banner</td>
                    <td className="py-2.5">PNG or JPG</td>
                    <td className="py-2.5">1200×628px recommended</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 font-medium text-foreground">Promotional PDF</td>
                    <td className="py-2.5">PDF</td>
                    <td className="py-2.5">Max 10 MB</td>
                  </tr>
                </tbody>
              </table>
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
            q="When is the asset submission deadline?"
            a="Asset deadlines are set by the organizer and will appear in your portal. Aim to submit at least 2 weeks before the event."
          />
          <FaqItem
            q="How do lead scans work?"
            a="Attendees can scan your booth QR code or you can scan their badge QR. Leads are available in your portal as a CSV export."
          />
          <FaqItem
            q="Can multiple people access our sponsor portal?"
            a="Currently one login per sponsor account. Multi-seat sponsor access is on the roadmap."
          />
          <FaqItem
            q="Who do I contact for booth logistics?"
            a="Reply to any organizer email or use the contact form in your sponsor portal once it's available."
          />
        </div>
      </section>

      <div className="pt-2 text-xs text-muted-foreground">
        Viewing as <Badge variant="secondary" className="text-xs">sponsor</Badge>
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
