/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * All Things AI site chrome for the events site (events.allthingsai.org).
 *
 * allthingsai.org (repo mrhinkle/allthingsai-org, `client/src/components/
 * Navbar.tsx` and `FooterSection.tsx`) is the source of truth for the header
 * menus and the footer columns. This file mirrors them, with two rules:
 * - a link to an allthingsai.org page is absolute (https://allthingsai.org/…),
 *   since this app has no such route;
 * - a page this events site owns (the 2027 event page, its save-the-date page,
 *   the events calendar) uses the local route.
 * Family links (allthingsai.org and its subdomains) open in the same tab, like
 * the logo; only third-party links open a new tab.
 */

export const ATAI_SITE_URL = 'https://allthingsai.org';
export const ATAI_NEWSLETTER_URL = 'https://news.allthingsai.org';
export const ATAI_CONTACT_URL = `${ATAI_SITE_URL}/contact`;
/** allthingsai.org's top-level "News" link — a local archive page, distinct
 * from ATAI_NEWSLETTER_URL (the Beehiiv subscribe destination "Subscribe"/
 * "Newsletter" links point to). */
export const ATAI_NEWS_HREF = `${ATAI_SITE_URL}/newsletter`;
/** shared/site-facts.json conference2027.eventPageUrl, as a local route. */
export const ATAI_2027_EVENT_HREF = '/events/all-things-ai-2027';
/** The 2027 save-the-date page this site owns (allthingsai.org links /#save-the-date). */
export const ATAI_2027_SAVE_THE_DATE_HREF = `${ATAI_2027_EVENT_HREF}/save-the-date`;

export type AtaiChromeLink = {
  label: string;
  href: string;
  /** Opens in a new tab with rel=noopener (third-party or newsletter links). */
  newTab?: boolean;
};

export type AtaiChromeGroup = { label: string; href?: string; children: AtaiChromeLink[] };

const site = (path: string) => `${ATAI_SITE_URL}${path}`;

/**
 * Header menus, in allthingsai.org order: Events, Get Involved, About.
 * Menus per Mark's 2026-10-11 spec (applied to allthingsai.org `staging` the
 * same day): Events = Overview, Why Attend, Save the Date, Executive AI Summit,
 * Meetups, Build an Agent Day, All Events; Get Involved drops The Arcade;
 * How We Dogfood AI came back under About on 2026-10-12 (Mark;
 * mrhinkle/allthingsai-org#185). Re-check allthingsai.org before trusting this.
 */
export const ATAI_HEADER_GROUPS: readonly AtaiChromeGroup[] = [
  {
    label: 'Events',
    children: [
      { label: 'Overview', href: site('/events') },
      { label: 'Why Attend', href: site('/why-attend') },
      // allthingsai.org links its homepage save-the-date band; this site owns
      // the 2027 save-the-date page, so the local route is used here.
      { label: 'Save the Date for ATAI 2027', href: ATAI_2027_SAVE_THE_DATE_HREF },
      { label: 'Executive AI Summit', href: site('/executive-summit') },
      { label: 'Meetups', href: site('/meetups') },
      { label: 'Build an Agent Day', href: site('/build-an-agent-day') },
      // allthingsai.org's "All Events" link: this site's upcoming-events index.
      { label: 'All Events', href: '/' },
    ],
  },
  {
    label: 'Get Involved',
    children: [
      { label: 'Speak', href: site('/speak') },
      { label: 'Sponsor', href: site('/sponsors') },
      { label: 'Scholarships', href: site('/ai-scholarships') },
      { label: 'Partner With Us', href: site('/partners') },
    ],
  },
  {
    label: 'About',
    children: [
      { label: 'Our Story', href: site('/about') },
      { label: 'How We Dogfood AI', href: site('/about/dogfooding-ai') },
      { label: 'News', href: ATAI_NEWS_HREF },
      { label: 'Advisory Board', href: site('/advisory-board') },
      { label: 'The Industry', href: site('/ai-industry') },
      { label: 'AI Skills for Work', href: site('/ai-fluency') },
      { label: 'Build the AI Future', href: site('/build-the-ai-future') },
      { label: 'Why the Triangle?', href: site('/why-the-triangle') },
    ],
  },
];

/** Footer link columns, in allthingsai.org order: Conference, Community, Connect. */
export const ATAI_FOOTER_COLUMNS: readonly AtaiChromeGroup[] = [
  {
    label: 'Conference',
    children: [
      { label: 'All Things AI 2027', href: site('/conference') },
      { label: '2027 event page', href: ATAI_2027_EVENT_HREF },
      // Mark, 2026-10-11: the year archives live on this site now.
      { label: '2026 Conference', href: '/events/all-things-ai-2026' },
      { label: '2025 Conference', href: '/events/all-things-open-ai-2025' },
    ],
  },
  {
    label: 'Community',
    children: [
      { label: 'Newsletter', href: ATAI_NEWSLETTER_URL, newTab: true },
      { label: 'Events', href: '/' },
      { label: 'Meetups', href: site('/meetups') },
      { label: 'Webinars', href: site('/webinars') },
      { label: 'The Industry', href: site('/industry') },
      { label: 'AI Skills for Work', href: site('/ai-fluency') },
      { label: 'Community Partners', href: site('/partners') },
      { label: 'Advisory Board', href: site('/advisory-board') },
      { label: 'Contact Us', href: ATAI_CONTACT_URL },
      { label: 'Speakers', href: site('/speakers') },
      { label: 'Session Archive', href: site('/sessions') },
      { label: 'AI Calendar', href: site('/ai-calendar') },
      { label: 'FAQ', href: site('/#faq') },
    ],
  },
  {
    label: 'Connect',
    children: [
      { label: 'info@allthingsai.org', href: 'mailto:info@allthingsai.org' },
      { label: 'LinkedIn', href: 'https://www.linkedin.com/company/all-things-ai-live/', newTab: true },
      { label: 'YouTube', href: 'https://www.youtube.com/@AllThingsAILive', newTab: true },
      { label: 'X (Twitter)', href: 'https://x.com/allthingsailive', newTab: true },
      { label: 'AI Meetup', href: 'https://www.meetup.com/all-things-ai-live/', newTab: true },
    ],
  },
];

/**
 * Footer columns as nav groups the site-footer editor can seed.
 * `external` is set only when the public link opens in a new tab. Same-tab
 * https and mailto links stay non-external so the first save keeps today's
 * tab behavior (`external` means new tab, not "absolute URL").
 */
export function ataiFooterColumnsAsNavGroups(): Array<{
  label: string;
  children: Array<{ label: string; href: string; external?: boolean }>;
}> {
  return ATAI_FOOTER_COLUMNS.map((column) => ({
    label: column.label,
    children: column.children.map((link) => ({
      label: link.label,
      href: link.href,
      ...(link.newTab ? { external: true } : {}),
    })),
  }));
}

/** Footer bottom-bar links, after the copyright line. */
export const ATAI_FOOTER_LEGAL_LINKS: readonly AtaiChromeLink[] = [
  { label: 'Privacy Policy', href: site('/privacy-policy') },
  { label: 'Code of Conduct', href: site('/code-of-conduct') },
  { label: 'Environmental Policy', href: site('/environmental-policy') },
  { label: 'Terms and Conditions', href: site('/terms-and-conditions') },
  { label: 'All Things Open', href: 'https://allthingsopen.org', newTab: true },
  { label: 'The AIE Network', href: 'https://theaie.net', newTab: true },
];

/** Staging marks a menu entry current when its path is the page's path. */
export function isAtaiLinkCurrent(pathname: string, link: AtaiChromeLink): boolean {
  return link.href.startsWith('/') && link.href === pathname;
}
