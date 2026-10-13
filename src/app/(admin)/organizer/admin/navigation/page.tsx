/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { requireAuthorized } from '@/lib/authz';
import { ataiFooterColumnsAsNavGroups } from '@/lib/atai-site-chrome';
import { seedRowsFromNavEntries } from '@/lib/nav-items';
import { listNavItemRows } from '@/lib/nav-items-query';
import { NavItemEditor } from '@/components/organizer/nav-item-editor';
import { EventFooterEditor } from '@/components/organizer/event-footer-editor';

/**
 * #832 / #2282: site-level navigation editor — the header links shown on
 * every non-event page, the All Things AI site footer columns, plus the
 * two literal footer columns ("Legal" and "Events") on the homepage's
 * site-directory section.
 */
export default async function SiteNavigationPage() {
  await requireAuthorized('organizer:admin');

  const [parentBarRows, headerRows, footerColumnRows, legalRows, eventsRows] = await Promise.all([
    listNavItemRows({ scope: 'SITE', placement: 'PARENT_BAR' }),
    listNavItemRows({ scope: 'SITE', placement: 'HEADER' }),
    listNavItemRows({ scope: 'SITE', placement: 'FOOTER' }),
    listNavItemRows({ scope: 'SITE', placement: 'FOOTER_LEGAL' }),
    listNavItemRows({ scope: 'SITE', placement: 'FOOTER_EVENTS' }),
  ]);

  // #2282: zero SITE FOOTER rows → seed the editor from the built-in ATA
  // columns. The first save persists the full list.
  const siteFooterRows =
    footerColumnRows.length > 0
      ? footerColumnRows
      : seedRowsFromNavEntries(ataiFooterColumnsAsNavGroups());
  const showingSeededSiteFooter = footerColumnRows.length === 0;

  return (
    <div>
      <div className="mb-8">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          Site administration
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Navigation</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Choose what appears in the site header, the All Things AI site
          footer, and the two footer columns below the homepage&apos;s fat
          footer. Leave a section empty to keep its built-in defaults —
          nothing here is required.
        </p>
      </div>

      <div className="space-y-6">
        <NavItemEditor
          scope="SITE"
          placement="PARENT_BAR"
          title="Parent site bar"
          description="The thin bar above the header on every public page. It shows only when Site settings has a parent site URL; mirror the parent brand site's own menu here. Links to the parent site and its subdomains open in the same tab. With no rows, the bar shows the site header links below."
          allowGroups
          initialRows={parentBarRows}
        />
        <NavItemEditor
          scope="SITE"
          placement="HEADER"
          title="Site header"
          description="Shown on every non-event page (home, news, about, legal)."
          allowGroups
          initialRows={headerRows}
        />
        <EventFooterEditor
          scope="SITE"
          title="Site footer columns"
          description={
            showingSeededSiteFooter
              ? 'Default columns are a preview of the All Things AI site footer. The first edit saves the entire list, so nothing is dropped. Until then, the public site still shows these built-in columns.'
              : 'These columns replace the built-in columns on the All Things AI site footer. Legal links are the section below. Powered by ConferenceOS stays fixed.'
          }
          initialRows={siteFooterRows}
        />
        <NavItemEditor
          scope="SITE"
          placement="FOOTER_LEGAL"
          title='Footer — "Legal" column'
          description="The homepage's site-directory footer, Legal column. When this list has rows, the All Things AI footer legal bar uses them too. An empty list keeps each surface on its own built-in links."
          initialRows={legalRows}
        />
        <NavItemEditor
          scope="SITE"
          placement="FOOTER_EVENTS"
          title='Footer — "Events" column'
          description="The homepage's site-directory footer, Events column."
          initialRows={eventsRows}
        />
      </div>
    </div>
  );
}
