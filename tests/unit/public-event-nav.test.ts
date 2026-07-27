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
// #851: baseline fixtures use cfpOpen so participation-route coverage still
// exercises Submit a Talk; closed/default cases are asserted separately.
const nav = publicEventNav(SLUG, { cfpOpen: true });

const groups = nav.filter(isNavGroup);
const topLevelLinks = nav.filter((e): e is NavLink => !isNavGroup(e));
const about = groups.find((g) => g.label === 'About') as NavGroup;
const getInvolved = groups.find((g) => g.label === 'Get Involved') as NavGroup;

describe('public event navigation', () => {
  it('leads with Get Involved, then browse surfaces, then About (#835)', () => {
    // #719: Sessions is no longer top-level — Schedule is the single session listing.
    // #720: participation actions move under Get Involved; Tickets top-level drops
    // because Register lives in that menu (header still has a Register CTA).
    // #736: Partners is a dedicated top-level browse surface (community partners).
    // #835: Home is gone (the logo is the home link) and Get Involved leads.
    expect(nav.map((e) => e.label)).toEqual([
      'Get Involved',
      'Schedule',
      'Speakers',
      'Sponsors',
      'Partners',
      'About',
    ]);
  });

  it('drops the Home tab — the header logo is the home link (#835)', () => {
    expect(nav.map((e) => e.label)).not.toContain('Home');
    expect(topLevelLinks.map((l) => l.href)).not.toContain(`/events/${SLUG}`);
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

  it('groups Register, Submit a Talk, Scholarship, Volunteer, Sponsor under Get Involved (#720 / #835)', () => {
    expect(getInvolved).toBeDefined();
    // #851: Submit a Talk leads while CFP is open (ahead of Register).
    expect(getInvolved.children.map((c) => c.label)).toEqual([
      'Submit a Talk',
      'Register',
      'Apply for a Scholarship',
      'Volunteer',
      'Sponsor the event',
    ]);
    expect(getInvolved.children.map((c) => c.href)).toEqual([
      `/events/${SLUG}/cfp`,
      `/events/${SLUG}/register`,
      `/events/${SLUG}/scholarships`,
      `/events/${SLUG}/volunteers`,
      `/events/${SLUG}/sponsors/prospectus`,
    ]);
  });

  it('keeps the prospectus link exact so Sponsors and Get Involved cannot both read as current (#835)', () => {
    const sponsorLink = getInvolved.children.find(
      (c) => c.label === 'Sponsor the event'
    )!;
    const sponsorsTab = topLevelLinks.find((l) => l.label === 'Sponsors')!;

    expect(sponsorLink.exact).toBe(true);
    expect(sponsorsTab.exact).toBe(true);
    // On the prospectus page only Get Involved lights up.
    expect(
      isNavItemActive(`/events/${SLUG}/sponsors/prospectus`, sponsorsTab)
    ).toBe(false);
    expect(isNavGroupActive(`/events/${SLUG}/sponsors/prospectus`, getInvolved)).toBe(
      true
    );
    // ...and on the sponsors page only Sponsors does.
    expect(isNavItemActive(`/events/${SLUG}/sponsors`, sponsorsTab)).toBe(true);
    expect(isNavGroupActive(`/events/${SLUG}/sponsors`, getInvolved)).toBe(false);
  });

  it('rewrites Register to the third-party ticket URL when provided (#784)', () => {
    const withExternal = publicEventNav(SLUG, {
      externalTicketUrl: 'https://lu.ma/space-jam',
      cfpOpen: true,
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
    const closed = publicEventNav(SLUG, { showRegister: false, cfpOpen: true });
    const involved = closed.filter(isNavGroup).find(
      (g) => g.label === 'Get Involved'
    ) as NavGroup;
    expect(involved.children.map((c) => c.label)).not.toContain('Register');
    expect(involved.children.map((c) => c.label)).toEqual([
      'Submit a Talk',
      'Apply for a Scholarship',
      'Volunteer',
      'Sponsor the event',
    ]);
  });

  it('includes Submit a Talk first among Get Involved children when cfpOpen is true (#851)', () => {
    const open = publicEventNav(SLUG, { cfpOpen: true });
    const involved = open.filter(isNavGroup).find(
      (g) => g.label === 'Get Involved'
    ) as NavGroup;
    expect(involved.children[0]).toEqual({
      href: `/events/${SLUG}/cfp`,
      label: 'Submit a Talk',
    });
    expect(involved.children.map((c) => c.label)).toContain('Submit a Talk');
  });

  it('omits Submit a Talk when cfpOpen is false or undefined (#851)', () => {
    for (const options of [{}, { cfpOpen: false }, { cfpOpen: undefined }]) {
      const closed = publicEventNav(SLUG, options);
      const involved = closed.filter(isNavGroup).find(
        (g) => g.label === 'Get Involved'
      ) as NavGroup;
      expect(involved.children.map((c) => c.label)).not.toContain(
        'Submit a Talk'
      );
      expect(involved.children.map((c) => c.href)).not.toContain(
        `/events/${SLUG}/cfp`
      );
    }
  });

  it('gates Submit a Talk independently of showRegister (#851)', () => {
    const registerOnly = publicEventNav(SLUG, {
      showRegister: true,
      cfpOpen: false,
    });
    const cfpOnly = publicEventNav(SLUG, {
      showRegister: false,
      cfpOpen: true,
    });
    const neither = publicEventNav(SLUG, {
      showRegister: false,
      cfpOpen: false,
    });

    const labels = (opts: { showRegister?: boolean; cfpOpen?: boolean }) => {
      const involved = publicEventNav(SLUG, opts)
        .filter(isNavGroup)
        .find((g) => g.label === 'Get Involved') as NavGroup;
      return involved.children.map((c) => c.label);
    };

    expect(labels({ showRegister: true, cfpOpen: false })).toEqual(
      registerOnly
        .filter(isNavGroup)
        .find((g) => g.label === 'Get Involved')!
        .children.map((c) => c.label)
    );
    expect(
      registerOnly
        .filter(isNavGroup)
        .find((g) => g.label === 'Get Involved')!
        .children.map((c) => c.label)
    ).toEqual([
      'Register',
      'Apply for a Scholarship',
      'Volunteer',
      'Sponsor the event',
    ]);
    expect(
      cfpOnly
        .filter(isNavGroup)
        .find((g) => g.label === 'Get Involved')!
        .children.map((c) => c.label)
    ).toEqual([
      'Submit a Talk',
      'Apply for a Scholarship',
      'Volunteer',
      'Sponsor the event',
    ]);
    expect(
      neither
        .filter(isNavGroup)
        .find((g) => g.label === 'Get Involved')!
        .children.map((c) => c.label)
    ).toEqual([
      'Apply for a Scholarship',
      'Volunteer',
      'Sponsor the event',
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
      `/events/${SLUG}/sponsors/prospectus`,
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

  it('leaves the event home reachable only via the logo, not a nav item (#835)', () => {
    // The Home tab used to be topLevelLinks[0] with exact:true. It is gone;
    // the (public) layout's brand link owns that destination now, so no nav
    // item should point at the bare event root.
    expect(topLevelLinks.map((l) => l.href)).not.toContain(`/events/${SLUG}`);
    for (const link of topLevelLinks) {
      expect(isNavItemActive(`/events/${SLUG}`, link)).toBe(false);
    }
  });
});
