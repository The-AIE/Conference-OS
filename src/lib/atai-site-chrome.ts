/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
/** shared/site-facts.json conference2027.eventPageUrl, as a local route. */
export const ATAI_2027_EVENT_HREF = '/events/all-things-ai-2027';

export type AtaiChromeLink = {
  label: string;
  href: string;
  /** Opens in a new tab with rel=noopener (third-party or newsletter links). */
  newTab?: boolean;
};

export type AtaiChromeGroup = { label: string; children: AtaiChromeLink[] };

const site = (path: string) => `${ATAI_SITE_URL}${path}`;

/** Header menus, in allthingsai.org order: Events, Get Involved, About. */
export const ATAI_HEADER_GROUPS: readonly AtaiChromeGroup[] = [
  {
    label: 'Events',
    children: [
      { label: 'All Things AI 2027', href: ATAI_2027_EVENT_HREF },
      { label: 'Save the date', href: `${ATAI_2027_EVENT_HREF}/save-the-date` },
      // allthingsai.org's page until the summit has its own event here.
      { label: 'Executive Summit', href: site('/executive-summit') },
      { label: 'Overview', href: site('/events') },
      { label: 'Meetups', href: site('/meetups') },
      { label: 'Build an Agent Day', href: site('/build-an-agent-day') },
      { label: '2026 Talks', href: site('/sessions') },
      // allthingsai.org's "Events website" link: this site's calendar.
      { label: 'Events website', href: '/' },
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
      { label: 'News', href: site('/newsletter') },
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
      { label: '2026 Conference', href: site('/2026') },
      { label: '2025 Conference', href: site('/2025') },
    ],
  },
  {
    label: 'Community',
    children: [
      { label: 'Events', href: site('/events') },
      { label: 'Meetups', href: site('/meetups') },
      { label: 'Webinars', href: site('/webinars') },
      { label: 'The Industry', href: site('/ai-industry') },
      { label: 'Community Partners', href: site('/partners') },
      { label: 'Advisory Board', href: site('/advisory-board') },
      { label: 'Speakers', href: site('/speakers') },
    ],
  },
  {
    label: 'Connect',
    children: [
      { label: 'Newsletter', href: ATAI_NEWSLETTER_URL, newTab: true },
      { label: 'Contact Us', href: ATAI_CONTACT_URL },
      { label: 'info@allthingsai.org', href: 'mailto:info@allthingsai.org' },
      { label: 'LinkedIn', href: 'https://www.linkedin.com/company/all-things-ai-live/', newTab: true },
      { label: 'YouTube', href: 'https://www.youtube.com/@AllThingsAILive', newTab: true },
      { label: 'X (Twitter)', href: 'https://x.com/allthingsailive', newTab: true },
      { label: 'AI Meetup', href: 'https://www.meetup.com/all-things-ai-live/', newTab: true },
    ],
  },
];

/** Footer bottom-bar links, after the copyright line. */
export const ATAI_FOOTER_LEGAL_LINKS: readonly AtaiChromeLink[] = [
  { label: 'Privacy Policy', href: site('/privacy-policy') },
  { label: 'All Things Open', href: 'https://allthingsopen.org', newTab: true },
  { label: 'The AIE Network', href: 'https://theaie.net', newTab: true },
];

/** Staging marks a menu entry current when its path is the page's path. */
export function isAtaiLinkCurrent(pathname: string, link: AtaiChromeLink): boolean {
  return link.href.startsWith('/') && link.href === pathname;
}
