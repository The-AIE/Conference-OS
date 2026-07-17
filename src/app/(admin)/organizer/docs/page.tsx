/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  BookOpen,
  Rocket,
  ArrowRight,
  Key,
  ExternalLink,
  ChevronRight,
} from "lucide-react";

export default async function DocsPage() {
  await requireRole("admin");

  const events = await prisma.event.findMany({
    select: { slug: true, name: true },
    orderBy: { startDate: "desc" },
    take: 5,
  });

  const firstSlug = events[0]?.slug;

  return (
    <div className="space-y-10 max-w-4xl">
      {/* Header */}
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-primary">
            <BookOpen className="size-5 text-primary-foreground" />
          </div>
          <div>
            <h1 className="font-heading text-2xl font-bold tracking-tight text-foreground">
              Documentation
            </h1>
            <p className="text-sm text-muted-foreground">
              How to use Conference OS — workflows, links, and reference
            </p>
          </div>
        </div>
      </div>

      {/* Quick Start */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground flex items-center gap-2">
          <Rocket className="size-5 text-primary" />
          Quick Start
        </h2>
        <Card>
          <CardContent className="pt-6">
            <ol className="space-y-5 text-sm">
              <Step n={1} title="Create a Venue" href="/organizer/venues">
                Add your conference venue with address and rooms. Each room gets a name, capacity, and type (Main Stage, Breakout, Workshop, etc.).
              </Step>
              <Step n={2} title="Create an Event" href="/organizer/events/new">
                Set the event name, dates, format (In-Person / Virtual / Hybrid), and assign a venue.
              </Step>
              <Step n={3} title="Configure Tickets" href={firstSlug ? `/organizer/events/${firstSlug}/settings` : undefined}>
                In Event Settings → Tickets tab, create ticket types (General, VIP, Student, etc.) with pricing and quantities. Add discount codes if needed.
              </Step>
              <Step n={4} title="Open Call for Papers" href={firstSlug ? `/organizer/events/${firstSlug}/cfp` : undefined}>
                Enable CFP in Event Settings so speakers can submit proposals. Set open/close dates.
              </Step>
              <Step n={5} title="Add Sponsors" href={firstSlug ? `/organizer/events/${firstSlug}/sponsors` : undefined}>
                Create sponsor tiers (Platinum, Gold, Silver, Bronze) and add sponsors with logos and booth assignments.
              </Step>
              <Step n={6} title="Publish" href={firstSlug ? `/organizer/events/${firstSlug}/settings` : undefined}>
                Set event status to &quot;Coming Soon&quot; (staging with email capture) or &quot;Published&quot; (fully live).
              </Step>
            </ol>
          </CardContent>
        </Card>
      </section>

      {/* Workflow: Speakers */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground">
          Speaker Workflow
        </h2>
        <Card>
          <CardContent className="pt-6 space-y-6">
            <p className="text-sm text-muted-foreground">
              The full lifecycle from call for papers to post-event follow-up:
            </p>
            <div className="space-y-3">
              <WorkflowStep
                step="1. Open CFP"
                desc="Enable Call for Papers in Event Settings. Set open/close dates and configure which talk formats you accept (Keynote, Session, Lightning, Workshop, Panel)."
                link={firstSlug ? `/organizer/events/${firstSlug}/settings` : undefined}
                linkLabel="Event Settings"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="2. Speakers Submit Proposals"
                desc="Speakers visit your event page and submit via the multi-step CFP wizard. They provide talk title, abstract, format, difficulty level, and bio."
                link={firstSlug ? `/${firstSlug}/cfp` : undefined}
                linkLabel="Public CFP Page"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="3. Review & Score"
                desc="Reviewers score submissions on relevance, clarity, speaker credibility, and overall quality. Each reviewer gives 1-5 stars per criteria."
                link={firstSlug ? `/organizer/events/${firstSlug}/cfp/review` : undefined}
                linkLabel="CFP Review"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="4. Accept / Decline"
                desc="Change submission status: Accepted, Declined, or Waitlisted. Accepted speakers appear in the CFP management list."
                link={firstSlug ? `/organizer/events/${firstSlug}/cfp` : undefined}
                linkLabel="CFP Management"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="5. Build Schedule"
                desc="Create sessions and assign accepted speakers to time slots and rooms. Set session type, track, and duration."
                link={firstSlug ? `/organizer/events/${firstSlug}/schedule` : undefined}
                linkLabel="Schedule Builder"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="6. Send Speaker Comms"
                desc="Use the 16 pre-built email templates to communicate with speakers: confirmation, logistics, reminders, and thank-yous."
                link={firstSlug ? `/organizer/events/${firstSlug}/comms` : undefined}
                linkLabel="Communications"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="7. Deadline Reminders"
                desc="The tickler system automatically sends reminders at 7, 3, and 1 day before deadlines (slides, bio, travel info, AV needs)."
                link={firstSlug ? `/organizer/events/${firstSlug}/settings` : undefined}
                linkLabel="Deadline Settings"
              />
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Workflow: Tickets */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground">
          Ticketing Workflow
        </h2>
        <Card>
          <CardContent className="pt-6 space-y-6">
            <p className="text-sm text-muted-foreground">
              From ticket creation to check-in and refunds:
            </p>
            <div className="space-y-3">
              <WorkflowStep
                step="1. Create Ticket Types"
                desc="In Event Settings → Tickets tab, add tiers like General Admission ($299), VIP ($599), Student ($99). Set quantity limits and sale windows."
                link={firstSlug ? `/organizer/events/${firstSlug}/settings` : undefined}
                linkLabel="Ticket Settings"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="2. Add Discount Codes"
                desc="Create percentage or fixed-amount codes (e.g., EARLY20 for 20% off). Set usage limits and expiration dates."
                link={firstSlug ? `/organizer/events/${firstSlug}/settings` : undefined}
                linkLabel="Discount Codes"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="3. Attendees Purchase"
                desc="Attendees select tickets on the public event page, apply discount codes, and pay via Stripe Checkout. Duplicate registrations are automatically blocked."
                link={firstSlug ? `/${firstSlug}/tickets` : undefined}
                linkLabel="Public Tickets Page"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="4. Manage Registrations"
                desc="View all registrations with search, filter by status/ticket type, and export to CSV. Each registration gets a unique QR code."
                link={firstSlug ? `/organizer/events/${firstSlug}/registrations` : undefined}
                linkLabel="Registrations"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="5. Check-In"
                desc="On event day, use the check-in page to scan QR codes or search by name. Track real-time attendance."
                link={firstSlug ? `/checkin/${firstSlug}` : undefined}
                linkLabel="Check-In Kiosk"
              />
              <WorkflowArrow />
              <WorkflowStep
                step="6. Refunds"
                desc="Process full or partial refunds directly from the registrations page. Refunds go through Stripe — no credit cards are stored."
                link={firstSlug ? `/organizer/events/${firstSlug}/registrations` : undefined}
                linkLabel="Refund Interface"
              />
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Admin Navigation Map */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground">
          Admin Navigation Map
        </h2>
        <Card>
          <CardContent className="pt-6">
            <div className="space-y-6 text-sm">
              <NavSection title="Global Pages">
                <NavLink href="/organizer/events" label="Events" desc="List, create, and manage all events" />
                <NavLink href="/organizer/venues" label="Venues" desc="Manage venues and rooms" />
                <NavLink href="/organizer/api-docs" label="API Docs" desc="Interactive Swagger API documentation" />
                <NavLink href="/organizer/auth-settings" label="Auth / SSO" desc="SAML, OAuth provider configuration" />
                <NavLink href="/organizer/backups" label="Backups" desc="Export config, push to GitHub" />
                <NavLink href="/organizer/docs" label="Documentation" desc="This page" />
              </NavSection>

              <NavSection title={`Per-Event Pages${firstSlug ? ` (${events[0]?.name})` : ""}`}>
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/settings` : "#"} label="Settings" desc="Event details, tickets, tracks, policies, API keys, SSO, MCP" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/registrations` : "#"} label="Registrations" desc="Attendee list, search, export, refunds" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/scholarships` : "#"} label="Scholarships" desc="Review and approve scholarship applications" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/cfp` : "#"} label="CFP" desc="Manage call for paper submissions" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/cfp/review` : "#"} label="CFP Review" desc="Score and rank submissions" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/schedule` : "#"} label="Schedule" desc="Build multi-track schedule with room assignments" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/sponsors` : "#"} label="Sponsors" desc="Manage sponsor tiers, logos, booths, assets" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/comms` : "#"} label="Comms" desc="Speaker email templates and scheduled messages" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/reports` : "#"} label="Reports" desc="Generate shareable analytics reports" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/theme` : "#"} label="Theme" desc="Visual theme editor with live preview" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/esp` : "#"} label="ESP" desc="Email service provider sync (Beehiiv, Kit, etc.)" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/virtual` : "#"} label="Virtual" desc="Webinar provider setup and virtual sessions" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/reviews` : "#"} label="Reviews" desc="Moderate post-event session reviews" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/support` : "#"} label="Support" desc="AI chatbot configuration and chat logs" />
                <NavLink href={firstSlug ? `/organizer/events/${firstSlug}/volunteers` : "#"} label="Volunteers" desc="Volunteer applications and shift assignments" />
              </NavSection>

              <NavSection title="Public Pages">
                <NavLink href={firstSlug ? `/${firstSlug}` : "#"} label="Event Landing Page" desc="Public event page with hero, schedule preview, speakers" />
                <NavLink href={firstSlug ? `/${firstSlug}/tickets` : "#"} label="Tickets" desc="Shopping cart and Stripe checkout" />
                <NavLink href={firstSlug ? `/${firstSlug}/schedule` : "#"} label="Schedule" desc="Public multi-track schedule view" />
                <NavLink href={firstSlug ? `/${firstSlug}/speakers` : "#"} label="Speakers" desc="Speaker cards with flip animation" />
                <NavLink href={firstSlug ? `/${firstSlug}/speakers/directory` : "#"} label="Speaker Directory" desc="Cross-event searchable speaker directory" />
                <NavLink href={firstSlug ? `/${firstSlug}/cfp` : "#"} label="CFP" desc="Call for papers submission wizard" />
                <NavLink href={firstSlug ? `/${firstSlug}/recap` : "#"} label="Recap" desc="Post-event recap with videos and reviews" />
              </NavSection>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* User Roles */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground flex items-center gap-2">
          <Key className="size-5 text-primary" />
          User Roles
        </h2>
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground mb-4">
              Roles are set in Clerk user metadata: <code className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold">{`{"role":"admin"}`}</code>
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="pb-3 text-left font-semibold text-foreground">Role</th>
                    <th className="pb-3 text-left font-semibold text-foreground">Access</th>
                    <th className="pb-3 text-left font-semibold text-foreground">Portal</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr><td className="py-2.5"><Badge>admin</Badge></td><td className="py-2.5 text-muted-foreground">Full admin dashboard, all settings</td><td className="py-2.5"><code className="text-xs text-muted-foreground">/organizer/*</code></td></tr>
                  <tr><td className="py-2.5"><Badge variant="secondary">speaker</Badge></td><td className="py-2.5 text-muted-foreground">View sessions, update bio, upload slides</td><td className="py-2.5"><code className="text-xs text-muted-foreground">/speaker/*</code></td></tr>
                  <tr><td className="py-2.5"><Badge variant="secondary">sponsor</Badge></td><td className="py-2.5 text-muted-foreground">Upload assets, view leads, manage booth</td><td className="py-2.5"><code className="text-xs text-muted-foreground">/sponsor/*</code></td></tr>
                  <tr><td className="py-2.5"><Badge variant="outline">attendee</Badge></td><td className="py-2.5 text-muted-foreground">Default role — register, view schedule, network</td><td className="py-2.5 text-muted-foreground">Public pages</td></tr>
                  <tr><td className="py-2.5"><Badge variant="outline">reviewer</Badge></td><td className="py-2.5 text-muted-foreground">Blind CFP review and scoring</td><td className="py-2.5"><code className="text-xs text-muted-foreground">/organizer/events/*/cfp/review</code></td></tr>
                  <tr><td className="py-2.5"><Badge variant="outline">promoter</Badge></td><td className="py-2.5 text-muted-foreground">View event analytics reports</td><td className="py-2.5"><code className="text-xs text-muted-foreground">/reports/*</code></td></tr>
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Required Services */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground flex items-center gap-2">
          <ExternalLink className="size-5 text-primary" />
          Required Services
        </h2>
        <Card>
          <CardContent className="pt-6">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="pb-3 text-left font-semibold text-foreground">Service</th>
                    <th className="pb-3 text-left font-semibold text-foreground">Purpose</th>
                    <th className="pb-3 text-left font-semibold text-foreground">Env Variable</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr><td className="py-2.5 font-medium text-foreground">PostgreSQL</td><td className="py-2.5 text-muted-foreground">Database</td><td className="py-2.5"><code className="text-xs bg-muted px-1.5 py-0.5 rounded">DATABASE_URL</code></td></tr>
                  <tr><td className="py-2.5 font-medium text-foreground">Clerk</td><td className="py-2.5 text-muted-foreground">Authentication &amp; roles</td><td className="py-2.5"><code className="text-xs bg-muted px-1.5 py-0.5 rounded">CLERK_SECRET_KEY</code></td></tr>
                  <tr><td className="py-2.5 font-medium text-foreground">Stripe</td><td className="py-2.5 text-muted-foreground">Payments &amp; refunds</td><td className="py-2.5"><code className="text-xs bg-muted px-1.5 py-0.5 rounded">STRIPE_SECRET_KEY</code></td></tr>
                  <tr><td className="py-2.5 font-medium text-foreground">Resend</td><td className="py-2.5 text-muted-foreground">Transactional email</td><td className="py-2.5"><code className="text-xs bg-muted px-1.5 py-0.5 rounded">RESEND_API_KEY</code></td></tr>
                  <tr><td className="py-2.5 font-medium text-foreground">Vercel</td><td className="py-2.5 text-muted-foreground">Hosting &amp; cron jobs</td><td className="py-2.5 text-muted-foreground">Deploy target</td></tr>
                </tbody>
              </table>
            </div>
            <div className="mt-4 pt-4 border-t">
              <p className="text-xs font-semibold text-foreground mb-2">Optional</p>
              <p className="text-xs text-muted-foreground">
                <code className="bg-muted px-1 py-0.5 rounded">ANTHROPIC_API_KEY</code> (AI chat) · <code className="bg-muted px-1 py-0.5 rounded">UPLOADTHING_SECRET</code> (file uploads) · <code className="bg-muted px-1 py-0.5 rounded">BEEHIIV_API_KEY</code> (newsletter) · <code className="bg-muted px-1 py-0.5 rounded">LIVESTORM_API_KEY</code> (virtual) · <code className="bg-muted px-1 py-0.5 rounded">TWILIO_ACCOUNT_SID</code> (SMS) · <code className="bg-muted px-1 py-0.5 rounded">GITHUB_PAT</code> (backups)
              </p>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Troubleshooting */}
      <section className="space-y-4">
        <h2 className="font-heading text-lg font-bold text-foreground">
          Troubleshooting
        </h2>
        <div className="space-y-3">
          <TroubleshootItem
            q="npm install fails with peer dependency errors"
            a="Use npm install --legacy-peer-deps"
          />
          <TroubleshootItem
            q="'Forbidden' error on admin pages"
            a={'Set {"role":"admin"} in the user\'s Public Metadata in Clerk Dashboard → Users → your user. Or visit /setup on first run to claim admin automatically.'}
          />
          <TroubleshootItem
            q="Stripe payments not completing"
            a="Run stripe listen --forward-to localhost:3000/api/webhooks/stripe (local dev) or configure the webhook URL in Stripe Dashboard (production). Check STRIPE_WEBHOOK_SECRET matches."
          />
          <TroubleshootItem
            q="Database connection errors"
            a="Verify DATABASE_URL in .env. For local: postgresql://user@localhost:5432/conference_os. For Supabase: use the Connection string from Settings → Database."
          />
          <TroubleshootItem
            q="Stale cache after code changes"
            a="Delete .next folder (rm -rf .next) and restart the dev server."
          />
        </div>
      </section>
    </div>
  );
}

function Step({ n, title, href, children }: { n: number; title: string; href?: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">{n}</span>
      <div className="flex-1">
        <div className="flex items-center gap-2">
          <p className="font-semibold text-foreground">{title}</p>
          {href && (
            <Button asChild variant="ghost" size="xs" className="text-primary h-5 px-1.5">
              <Link href={href}>
                Open <ArrowRight className="size-3 ml-0.5" />
              </Link>
            </Button>
          )}
        </div>
        <p className="text-muted-foreground mt-0.5">{children}</p>
      </div>
    </li>
  );
}

function WorkflowStep({ step, desc, link, linkLabel }: { step: string; desc: string; link?: string; linkLabel?: string }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-foreground">{step}</p>
          <p className="text-xs text-muted-foreground mt-1">{desc}</p>
        </div>
        {link && linkLabel && (
          <Button asChild variant="ghost" size="xs" className="shrink-0 text-primary">
            <Link href={link}>
              {linkLabel} <ArrowRight className="size-3 ml-1" />
            </Link>
          </Button>
        )}
      </div>
    </div>
  );
}

function WorkflowArrow() {
  return (
    <div className="flex justify-center">
      <ChevronRight className="size-4 text-muted-foreground rotate-90" />
    </div>
  );
}

function NavSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-3">{title}</p>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function NavLink({ href, label, desc }: { href: string; label: string; desc: string }) {
  return (
    <Link
      href={href}
      className="flex items-center justify-between rounded-lg px-3 py-2 hover:bg-muted transition-colors group"
    >
      <div className="flex items-center gap-3">
        <span className="text-sm font-medium text-foreground group-hover:text-primary transition-colors">{label}</span>
        <span className="text-xs text-muted-foreground hidden sm:inline">{desc}</span>
      </div>
      <ArrowRight className="size-3.5 text-muted-foreground group-hover:text-primary transition-colors" />
    </Link>
  );
}

function TroubleshootItem({ q, a }: { q: string; a: string }) {
  return (
    <Card>
      <CardContent className="pt-4 pb-4">
        <p className="text-sm font-semibold text-foreground mb-1">{q}</p>
        <p className="text-xs text-muted-foreground">{a}</p>
      </CardContent>
    </Card>
  );
}
