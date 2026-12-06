/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Organizer actions for community partner codes: authorization runs before
 * any data access, partners are scoped to the slug's event, and every write
 * revalidates the pages that show the code, including the name-slug page.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeCommunityPartnerNotes } from '../../src/lib/community-partners-core';

const mocks = vi.hoisted(() => ({
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  affiliateOrgFindFirst: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorUpdate: vi.fn(),
  listCommunityPartners: vi.fn(),
  createPartnerDiscountCode: vi.fn(),
  createMissingPartnerDiscountCodes: vi.fn(),
  setPartnerDiscountCode: vi.fn(),
  setPartnerCodePublished: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: mocks.requireEventPermission,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    affiliateOrganization: { findFirst: mocks.affiliateOrgFindFirst },
    eventSponsor: {
      findFirst: mocks.eventSponsorFindFirst,
      update: mocks.eventSponsorUpdate,
    },
  },
}));
vi.mock('@/lib/community-partners', () => ({
  listCommunityPartners: mocks.listCommunityPartners,
  createCommunityPartner: vi.fn(),
  updateCommunityPartner: vi.fn(),
  deleteCommunityPartner: vi.fn(),
}));
vi.mock('@/lib/partner-discount-code-server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/partner-discount-code-server')>()),
  createPartnerDiscountCode: mocks.createPartnerDiscountCode,
  createMissingPartnerDiscountCodes: mocks.createMissingPartnerDiscountCodes,
  setPartnerDiscountCode: mocks.setPartnerDiscountCode,
  setPartnerCodePublished: mocks.setPartnerCodePublished,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { PartnerDiscountLinkError } from '../../src/lib/partner-discount-code-server';
import {
  createAllPartnerCodesAction,
  createPartnerCodeAction,
  setPartnerCodePublishedAction,
  setPartnerDiscountCodeAction,
} from '../../src/app/(admin)/organizer/events/[slug]/community-partners/actions';

const SLUG = 'ata-2027';
const partnerOrg = (eventSponsorId: string | null, name = 'The Loading Dock') => ({
  id: 'org_1',
  name,
  notes: encodeCommunityPartnerNotes({ eventSponsorId }),
});

function revalidated(): string[] {
  return mocks.revalidatePath.mock.calls.map((call) => call[0] as string);
}

function expectNoDataAccess() {
  expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  expect(mocks.affiliateOrgFindFirst).not.toHaveBeenCalled();
  expect(mocks.eventSponsorFindFirst).not.toHaveBeenCalled();
  expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  expect(mocks.listCommunityPartners).not.toHaveBeenCalled();
  expect(mocks.createPartnerDiscountCode).not.toHaveBeenCalled();
  expect(mocks.createMissingPartnerDiscountCodes).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventPermission.mockResolvedValue('admin_1');
  mocks.eventFindUnique.mockResolvedValue({ id: 'event_1', slug: SLUG });
  mocks.affiliateOrgFindFirst.mockResolvedValue(partnerOrg('es_1'));
  mocks.createPartnerDiscountCode.mockResolvedValue({ status: 'created', code: 'LOADINGDOCK25' });
  mocks.setPartnerDiscountCode.mockResolvedValue(undefined);
  mocks.eventSponsorUpdate.mockResolvedValue({});
});

describe('createPartnerCodeAction', () => {
  it('touches no data when the caller lacks event management permission', async () => {
    mocks.requireEventPermission.mockRejectedValue(new Error('Forbidden'));
    const result = await createPartnerCodeAction(SLUG, 'org_1', 'CED25');
    expect(result).toEqual({ success: false, error: 'Could not create the code.' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', { eventSlug: SLUG });
    expectNoDataAccess();
  });

  it("refuses a partner from another event (lookup is scoped to the slug's event)", async () => {
    mocks.affiliateOrgFindFirst.mockResolvedValue(null);
    const result = await createPartnerCodeAction(SLUG, 'org_other', null);
    expect(result.success).toBe(false);
    expect(mocks.affiliateOrgFindFirst.mock.calls[0][0].where).toEqual({
      id: 'org_other',
      eventId: 'event_1',
    });
    expect(mocks.createPartnerDiscountCode).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('refuses an affiliate organization that is not a community partner', async () => {
    mocks.affiliateOrgFindFirst.mockResolvedValue({ id: 'org_1', name: 'Plain', notes: 'just notes' });
    const result = await createPartnerCodeAction(SLUG, 'org_1', null);
    expect(result.success).toBe(false);
    expect(mocks.createPartnerDiscountCode).not.toHaveBeenCalled();
  });

  it('reports a partner with no listing record without creating anything', async () => {
    mocks.affiliateOrgFindFirst.mockResolvedValue(partnerOrg(null));
    const result = await createPartnerCodeAction(SLUG, 'org_1', null);
    expect(result).toEqual({ success: false, error: 'This partner has no listing record.' });
    expect(mocks.createPartnerDiscountCode).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("creates for the slug's event as the caller and revalidates the portal and both partner page URLs", async () => {
    const result = await createPartnerCodeAction(SLUG, 'org_1', 'dock25');
    expect(result).toEqual({ success: true });
    expect(mocks.createPartnerDiscountCode).toHaveBeenCalledWith({
      eventId: 'event_1',
      eventSponsorId: 'es_1',
      actorId: 'admin_1',
      code: 'dock25',
    });
    expect(revalidated()).toEqual(
      expect.arrayContaining([
        `/organizer/events/${SLUG}/community-partners`,
        '/sponsor/es_1',
        `/events/${SLUG}/partners/es_1`,
        `/events/${SLUG}/partners/the-loading-dock`,
        `/events/${SLUG}/sponsors/the-loading-dock`,
      ])
    );
  });

  it('surfaces a create error and revalidates nothing', async () => {
    mocks.createPartnerDiscountCode.mockResolvedValue({
      status: 'error',
      error: 'CED25 is already in use. Pick another code.',
    });
    const result = await createPartnerCodeAction(SLUG, 'org_1', 'CED25');
    expect(result).toEqual({ success: false, error: 'CED25 is already in use. Pick another code.' });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('createAllPartnerCodesAction', () => {
  it('touches no data when the caller lacks event management permission', async () => {
    mocks.requireEventPermission.mockRejectedValue(new Error('Forbidden'));
    const result = await createAllPartnerCodesAction(SLUG);
    expect(result).toEqual({ success: false, error: 'Could not create the codes.' });
    expectNoDataAccess();
  });

  it('reports an unknown event without listing partners', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await createAllPartnerCodesAction(SLUG);
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.listCommunityPartners).not.toHaveBeenCalled();
  });

  it("creates for the slug's partners, reports one line each, and revalidates each listed partner", async () => {
    mocks.listCommunityPartners.mockResolvedValue([
      { eventSponsorId: 'es_ced', name: 'CED' },
      { eventSponsorId: 'es_dock', name: 'The Loading Dock' },
      { eventSponsorId: '', name: 'Broken' },
    ]);
    mocks.createMissingPartnerDiscountCodes.mockResolvedValue([
      { name: 'CED', result: { status: 'created', code: 'CED25' } },
      { name: 'The Loading Dock', result: { status: 'existing', code: 'LOADINGDOCK25' } },
      { name: 'Broken', result: { status: 'error', error: 'Partner has no listing record.' } },
    ]);

    const result = await createAllPartnerCodesAction(SLUG);

    expect(mocks.listCommunityPartners).toHaveBeenCalledWith('event_1');
    expect(mocks.createMissingPartnerDiscountCodes).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'event_1', actorId: 'admin_1' })
    );
    expect(result).toEqual({
      success: true,
      lines: [
        { name: 'CED', outcome: 'Created CED25' },
        { name: 'The Loading Dock', outcome: 'Already had LOADINGDOCK25' },
        { name: 'Broken', outcome: 'Partner has no listing record.' },
      ],
    });
    const paths = revalidated();
    expect(paths).toEqual(
      expect.arrayContaining([
        '/sponsor/es_ced',
        '/sponsor/es_dock',
        `/events/${SLUG}/partners/ced`,
        `/events/${SLUG}/partners/the-loading-dock`,
      ])
    );
    expect(paths).not.toContain('/sponsor/');
    expect(paths.some((path) => path.endsWith('/partners/broken'))).toBe(false);
  });
});

describe('setPartnerCodePublishedAction', () => {
  it('touches no data when the caller lacks event management permission', async () => {
    mocks.requireEventPermission.mockRejectedValue(new Error('Forbidden'));
    const result = await setPartnerCodePublishedAction(SLUG, 'es_1', true, 'dc_echo');
    expect(result.success).toBe(false);
    expect(mocks.setPartnerCodePublished).not.toHaveBeenCalled();
    expectNoDataAccess();
  });

  it("publishes for the slug's event as the caller, pinned to the reviewed code id", async () => {
    mocks.setPartnerCodePublished.mockResolvedValue({ companyName: 'The Loading Dock' });
    const result = await setPartnerCodePublishedAction(SLUG, 'es_1', true, 'dc_dock');
    expect(result).toEqual({ success: true, id: 'es_1' });
    expect(mocks.setPartnerCodePublished).toHaveBeenCalledWith({
      eventId: 'event_1',
      eventSponsorId: 'es_1',
      publish: true,
      expectedDiscountCodeId: 'dc_dock',
      actorId: 'admin_1',
    });
    expect(revalidated()).toEqual(
      expect.arrayContaining([
        `/organizer/events/${SLUG}/community-partners`,
        '/sponsor/es_1',
        `/events/${SLUG}/partners/es_1`,
        `/events/${SLUG}/partners/the-loading-dock`,
      ])
    );
  });

  it('surfaces a refusal (for example, the code changed) and revalidates nothing', async () => {
    mocks.setPartnerCodePublished.mockRejectedValue(
      new PartnerDiscountLinkError("This partner's code changed. Reload, review the warnings, and try again.")
    );
    const result = await setPartnerCodePublishedAction(SLUG, 'es_1', true, 'dc_echo');
    expect(result).toEqual({
      success: false,
      error: "This partner's code changed. Reload, review the warnings, and try again.",
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('hides unexpected errors behind a generic message', async () => {
    mocks.setPartnerCodePublished.mockRejectedValue(new Error('db down: secret detail'));
    const result = await setPartnerCodePublishedAction(SLUG, 'es_1', false);
    expect(result).toEqual({ success: false, error: 'Failed to update the partner page setting' });
  });
});

describe('setPartnerDiscountCodeAction revalidation', () => {
  it("revalidates the partner's name-slug page, not just the id page", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({ sponsor: { companyName: 'The Loading Dock' } });
    const result = await setPartnerDiscountCodeAction(SLUG, 'es_1', 'dc_1');
    expect(result).toEqual({ success: true, id: 'es_1' });
    expect(mocks.setPartnerDiscountCode).toHaveBeenCalledWith('event_1', 'es_1', 'dc_1');
    expect(mocks.eventSponsorFindFirst.mock.calls[0][0].where).toEqual({
      id: 'es_1',
      eventId: 'event_1',
    });
    expect(revalidated()).toEqual(
      expect.arrayContaining([
        '/sponsor/es_1',
        `/events/${SLUG}/partners/es_1`,
        `/events/${SLUG}/partners/the-loading-dock`,
      ])
    );
  });
});
