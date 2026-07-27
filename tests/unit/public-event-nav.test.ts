/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  publicEventNav,
  isNavGroup,
  isNavGroupActive,
  isNavItemActive,
  type NavGroup,
  type NavLink,
} from '../../src/lib/public-event-nav';

const SLUG = 'ai-space-jam';
const nav = publicEventNav(SLUG);

const groups = nav.filter(isNavGroup);
const topLevelLinks = nav.filter((e): e is NavLink => !isNavGroup(e));
const about = groups.find((g) => g.label === 'About') as NavGroup;
const getInvolved = groups.find((g) => g.label === 'Get Involved') as NavGroup;

describe('public event navigation', () => {
  it('shows browse surfaces top-level with About + Get Involved menus (#720)', () => {
    // #719: Sessions is no longer top-level — Schedule is the single session listing.
    // #720: participation actions move under Get Involved; Tickets top-level drops
    // because Register lives in that menu (header still has a Register CTA).
    // #736: Partners is a dedicated top-level browse surface (community partners).
    expect(nav.map((e) => e.label)).toEqual([
      'Home',
      'Schedule',
      'Speakers',
      'Sponsors',
      'Partners',
      'About',
      'Get Involved',
    ]);
  });

  it('surfaces Partners as a top-level item routing to /partners (#736)', () => {
    const partners = topLevelLinks.find((l) => l.label === 'Partners');
    expect(partners).toEqual({
      href: `/events/${SLUG}/partners`,
      label: 'Partners',
    });
    expect(topLevelLinks.map((l) => l.href)).toContain(
      `/events/${SLUG}/partners`
    );
  });

  it('does not surface Sessions as a top-level item (Schedule owns session listings)', () => {
    const topLevelLabels = topLevelLinks.map((l) => l.label);
    const topLevelHrefs = topLevelLinks.map((l) => l.href);
    expect(topLevelLabels).not.toContain('Sessions');
    expect(topLevelHrefs).not.toContain(`/events/${SLUG}/sessions`);
    expect(topLevelHrefs).toContain(`/events/${SLUG}/schedule`);
  });

  it('surfaces FAQ under the About menu so attendees can find it (#740)', () => {
    expect(about).toBeDefined();
    expect(about.children.map((c) => c.label)).toEqual([
      'Venue & Travel',
      'FAQ',
    ]);
    expect(about.children.map((c) => c.href)).toEqual([
      `/events/${SLUG}/venue`,
      `/events/${SLUG}/faq`,
    ]);
    // Primary gap for #740: FAQ must not require a direct URL.
    const faq = about.children.find((c) => c.label === 'FAQ');
    expect(faq?.href).toBe(`/events/${SLUG}/faq`);
  });

  it('groups Register, Submit a Talk, Scholarship, Volunteer under Get Involved (#720)', () => {
    expect(getInvolved).toBeDefined();
    expect(getInvolved.children.map((c) => c.label)).toEqual([
      'Register',
      'Submit a Talk',
      'Apply for a Scholarship',
      'Volunteer',
    ]);
    expect(getInvolved.children.map((c) => c.href)).toEqual([
      `/events/${SLUG}/register`,
      `/events/${SLUG}/cfp`,
      `/events/${SLUG}/scholarships`,
      `/events/${SLUG}/volunteers`,
    ]);
  });

  it('rewrites Register to the third-party ticket URL when provided (#784)', () => {
    const withExternal = publicEventNav(SLUG, {
      externalTicketUrl: 'https://lu.ma/space-jam',
    });
    const involved = withExternal.filter(isNavGroup).find(
      (g) => g.label === 'Get Involved'
    ) as NavGroup;
    const register = involved.children.find((c) => c.label === 'Register');
    expect(register).toEqual({
      href: 'https://lu.ma/space-jam',
      label: 'Register',
      external: true,
    });
  });

  it('omits Register when showRegister is false (closed/past) (#784)', () => {
    const closed = publicEventNav(SLUG, { showRegister: false });
    const involved = closed.filter(isNavGroup).find(
      (g) => g.label === 'Get Involved'
    ) as NavGroup;
    expect(involved.children.map((c) => c.label)).not.toContain('Register');
    expect(involved.children.map((c) => c.label)).toEqual([
      'Submit a Talk',
      'Apply for a Scholarship',
      'Volunteer',
    ]);
  });

  it('does not surface CFP, Scholarships or Volunteer as top-level items', () => {
    const topLevelHrefs = topLevelLinks.map((l) => l.href);
    expect(topLevelHrefs).not.toContain(`/events/${SLUG}/cfp`);
    expect(topLevelHrefs).not.toContain(`/events/${SLUG}/scholarships`);
    expect(topLevelHrefs).not.toContain(`/events/${SLUG}/volunteers`);
    expect(topLevelHrefs).not.toContain(`/events/${SLUG}/register`);
  });

  it('keeps every route reachable — grouping must not drop a destination', () => {
    const reachable = new Set(
      nav.flatMap((e) => (isNavGroup(e) ? e.children.map((c) => c.href) : [e.href]))
    );
    for (const href of [
      `/events/${SLUG}`,
      `/events/${SLUG}/schedule`,
      `/events/${SLUG}/speakers`,
      `/events/${SLUG}/sponsors`,
      `/events/${SLUG}/partners`,
      `/events/${SLUG}/venue`,
      `/events/${SLUG}/faq`,
      `/events/${SLUG}/cfp`,
      `/events/${SLUG}/scholarships`,
      `/events/${SLUG}/volunteers`,
      `/events/${SLUG}/register`,
    ]) {
      expect(reachable).toContain(href);
    }
  });

  it('marks About current whenever the visitor is on any page inside it', () => {
    expect(isNavGroupActive(`/events/${SLUG}/venue`, about)).toBe(true);
    expect(isNavGroupActive(`/events/${SLUG}/faq`, about)).toBe(true);
    expect(isNavGroupActive(`/events/${SLUG}/cfp`, about)).toBe(false);
    expect(isNavGroupActive(`/events/${SLUG}/speakers`, about)).toBe(false);
  });

  it('marks Get Involved current on participation pages', () => {
    expect(isNavGroupActive(`/events/${SLUG}/cfp`, getInvolved)).toBe(true);
    expect(isNavGroupActive(`/events/${SLUG}/register`, getInvolved)).toBe(true);
    expect(
      isNavGroupActive(`/events/${SLUG}/scholarships/confirm`, getInvolved)
    ).toBe(true);
    expect(isNavGroupActive(`/events/${SLUG}/volunteers`, getInvolved)).toBe(
      true
    );
    expect(isNavGroupActive(`/events/${SLUG}/speakers`, getInvolved)).toBe(
      false
    );
  });

  it('keeps Home exact so it is not active on every nested page', () => {
    const home = topLevelLinks[0]!;
    expect(isNavItemActive(`/events/${SLUG}`, home)).toBe(true);
    expect(isNavItemActive(`/events/${SLUG}/`, home)).toBe(true);
    expect(isNavItemActive(`/events/${SLUG}/schedule`, home)).toBe(false);
  });
});
