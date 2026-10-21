/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireAuthorized } from '@/lib/authz';
import { Award, Building2, Calendar, ClipboardCheck, Eye, FileText, FlaskConical, Globe, KeyRound, Mail, Megaphone, MapPin, Palette, Plug, RefreshCw, Server, ShieldCheck, Signpost, Sparkles, Users } from 'lucide-react';

/**
 * Whole-site Administration landing (#274).
 * Scaffold entry for org/site-level tools. Individual tools are follow-ups;
 * access remains admin-gated until RBAC #233 refines site vs event roles.
 * POC (#419): gated via authorize() / organizer:admin.
 */
export default async function SiteAdminPage() {
  await requireAuthorized('organizer:admin');

  const futureAreas = [
    {
      title: 'Organization profile',
      description: 'Org name, contact, and default timezone for new events.',
      icon: Building2,
      status: 'Planned',
    },
    {
      title: 'Default branding',
      description: 'Sitewide logo, colors, and email chrome defaults.',
      icon: Palette,
      status: 'Planned',
    },
  ] as const;

  return (
    <div>
      <div className="mb-8">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          Site administration
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Administration</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Manage Conference OS across every event — distinct from a single
          event&apos;s organizer workspace. Event-specific settings stay under
          each event&apos;s sidebar.
        </p>
      </div>

      <section aria-labelledby="site-admin-now-heading" className="mb-10">
        <h2
          id="site-admin-now-heading"
          className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Available now
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Link
            href="/organizer/events"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Calendar className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Events</h3>
              <p className="mt-1 text-sm text-gray-400">
                Create and open event workspaces for schedule, tickets, CFP, and
                more.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/organization"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Globe className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Site settings</h3>
              <p className="mt-1 text-sm text-gray-400">
                Name, logo, featured event and social links for the public site.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/legal"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <FileText className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Legal documents</h3>
              <p className="mt-1 text-sm text-gray-400">
                Terms, privacy, cookies, code of conduct, accessibility, and
                refunds — install-specific Markdown, not the template.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/venues"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <MapPin className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Venues</h3>
              <p className="mt-1 text-sm text-gray-400">
                Shared venue and room inventory used across events.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/compliance/data-requests"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Users className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Data-subject rights</h3>
              <p className="mt-1 text-sm text-gray-400">
                Export or erase/anonymize attendee PII for GDPR/CCPA requests.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/karma"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Sparkles className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Karma activities</h3>
              <p className="mt-1 text-sm text-gray-400">
                Point catalog for engagement actions (profile, CFP, reviews, more).
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/badges"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Award className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Achievement badges</h3>
              <p className="mt-1 text-sm text-gray-400">
                Threshold and role badges auto-awarded from karma and roles.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/users"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Users className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Users &amp; roles</h3>
              <p className="mt-1 text-sm text-gray-400">
                Invite organizers and assign site vs event privileges, plus
                per-person MCP access. Lists everyone with access.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/mcp-access"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <KeyRound className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">MCP admin access</h3>
              <p className="mt-1 text-sm text-gray-400">
                Connect Claude, ChatGPT, or an API key over MCP. Turn a
                person&apos;s MCP access on in Users &amp; roles.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/hardening"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <ShieldCheck className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Site hardening</h3>
              <p className="mt-1 text-sm text-gray-400">
                Run the install security posture check and get actionable
                remediation. CLI: npm run harden.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/integrations"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Plug className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Integrations</h3>
              <p className="mt-1 text-sm text-gray-400">
                Platform connection inventory and per-event enablement. Moved
                off the event Operations nav; site admins only.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/esp"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Mail className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">ESP</h3>
              <p className="mt-1 text-sm text-gray-400">
                Email service providers (Beehiiv, etc.): deployment-wide binding
                and sealed webinar key. Admin-only.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/navigation"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Signpost className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Navigation</h3>
              <p className="mt-1 text-sm text-gray-400">
                Choose the links in the site header and homepage footer
                columns, no deploy required.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/demo-mode"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Eye className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Demo Mode</h3>
              <p className="mt-1 text-sm text-gray-400">
                Enable product demos per event and open default persona profiles
                (organizer, staff, volunteer, sponsor, attendee). Admin-only.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/qa-mode"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <ClipboardCheck className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">QA walkthrough</h3>
              <p className="mt-1 text-sm text-gray-400">
                Turn on the top-drop feedback panel for product walkthroughs.
                Checklist + BugReport export; admin-gated.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/test-mode"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <FlaskConical className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Test Mode</h3>
              <p className="mt-1 text-sm text-gray-400">
                Switch your effective login to a fabricated test identity to
                submit registration/CFP/sponsor/volunteer forms. Admin-only,
                disabled in production.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/system"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Server className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">System</h3>
              <p className="mt-1 text-sm text-gray-400">
                This deployment&apos;s version/build SHA and environment — read-only
                identity of what is running now.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/announcement"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <Megaphone className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Site announcement</h3>
              <p className="mt-1 text-sm text-gray-400">
                An optional strip above the header on every public page, with
                color presets and a link.
              </p>
            </div>
          </Link>
          <Link
            href="/organizer/admin/updates"
            className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80"
          >
            <RefreshCw className="h-6 w-6 shrink-0 text-blue-400" aria-hidden={true} />
            <div>
              <h3 className="font-semibold text-white">Updates</h3>
              <p className="mt-1 text-sm text-gray-400">
                Running vs blessed release, skew, and one-button Update for
                pinned customer installs.
              </p>
            </div>
          </Link>
        </div>
      </section>

      <section aria-labelledby="site-admin-planned-heading">
        <h2
          id="site-admin-planned-heading"
          className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Coming next
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2">
          {futureAreas.map((area) => {
            const Icon = area.icon;
            return (
              <li
                key={area.title}
                className="flex gap-4 rounded-lg border border-dashed border-gray-700 bg-gray-900/40 p-5"
              >
                <Icon className="h-6 w-6 shrink-0 text-gray-500" aria-hidden={true} />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-gray-200">{area.title}</h3>
                    <span className="rounded-full bg-gray-800 px-2 py-0.5 text-xs text-gray-400">
                      {area.status}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-gray-500">{area.description}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
