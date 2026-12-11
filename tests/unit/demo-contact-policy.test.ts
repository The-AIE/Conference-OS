/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isPlaceholderEmail, publicContactEmail, publicWebsiteUrl } from '@/lib/placeholder-contact';
const db = vi.hoisted(() => ({ findUnique: vi.fn(), update: vi.fn(), sponsors: vi.fn(), permission: vi.fn() })); vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: db.findUnique, update: db.update }, eventSponsor: { findMany: db.sponsors } } }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: db.permission })); vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement('a', { href }, children) }));
import { sponsorSignupSchema, sponsorSignupSchemaForEvent } from '@/lib/services/sponsorship';
import { updateAiAgent } from '@/app/(admin)/organizer/events/[slug]/settings/actions/integrations';
import SponsorDetailPage from '@/app/(public)/events/[eventSlug]/sponsors/[eventSponsorId]/page';
const demo = { id: 'fixture', demoMode: true, slug: 'ai-space-jam', seedBatch: 'seed-ai-space-jam:20261202T000000Z:abcdef01' }; const email = 'sponsors@ai-space-jam.example.invalid'; const website = 'https://fictional.example.invalid/';
const input = { companyName: 'Fictional Sponsor', website, contactName: 'Demo contact', contactEmail: email, tierId: 'demo-tier' }; const settings = { agentEnabled: true, agentName: 'Demo guide', agentContext: null, agentGreeting: null, agentAvatarUrl: null, supportEmail: email };
beforeEach(() => { vi.clearAllMocks(); db.findUnique.mockResolvedValue(demo); db.permission.mockResolvedValue(undefined); });
it('accepts only reserved demo contacts with matching server-owned event provenance', () => {
  for (const slug of ['ai-space-jam', 'orbital-summit-2026']) {
    const event = { slug, demoMode: true, seedBatch: `seed-${slug}:20261202T000000Z:abcdef01` }; expect(publicContactEmail(email, event)).toBe(email); expect(publicWebsiteUrl(website, event)).toBe(website); expect(sponsorSignupSchemaForEvent(event).parse(input)).toEqual(input);
  }
  expect(sponsorSignupSchema.safeParse(input).success).toBe(false);
  for (const event of [undefined, { ...demo, demoMode: false }, { ...demo, demoMode: null }, { ...demo, seedBatch: null }, { ...demo, slug: 'live-event' },
    { ...demo, seedBatch: 'seed-orbital-summit-2026:20261202T000000Z:abcdef01' }, { ...demo, seedBatch: 'seed-ai-space-jam:' }]) {
    expect(isPlaceholderEmail(email, event)).toBe(true); expect(publicWebsiteUrl(website, event)).toBeNull();
  }
  expect(publicContactEmail('contact@example.com', demo)).toBeNull(); expect(publicContactEmail('demo@sample.example.invalid', demo)).toBe('demo@sample.example.invalid'); expect(publicWebsiteUrl('https://other.invalid', demo)).toBeNull();
});
it('renders reserved sponsor destinations only for the identified demo event', async () => {
  for (const event of [demo, { ...demo, seedBatch: null }]) {
    db.sponsors.mockResolvedValue([{ id: 'sponsor', event: { ...event, name: 'Demo' }, paid: true,
      sponsor: { ...input, logoUrl: null, description: null, linkedinUrl: null, xHandle: null },
      tier: { name: 'Supporter', kind: 'LEVEL' }, virtualBooth: null, logoUrl: null, boothNumber: null }]);
    const html = renderToStaticMarkup(await SponsorDetailPage({ params: Promise.resolve({ eventSlug: event.slug, eventSponsorId: 'fictional-sponsor' }) })); expect(html.includes(`href="${website}"`)).toBe(event.seedBatch !== null);
  }
});
it('re-saves demo support settings using database provenance and refuses caller-supplied provenance', async () => {
  let stored = { ...demo, supportEmail: email };
  db.update.mockImplementation(({ data }) => { stored = { ...stored, ...data }; return Promise.resolve(stored); });
  expect(await updateAiAgent(demo.id, settings)).toEqual({ ok: true, data: null });
  expect(stored.supportEmail).toBe(email); expect(db.update).toHaveBeenCalledTimes(1);
  db.update.mockClear();
  db.findUnique.mockResolvedValue({ ...demo, seedBatch: null });
  await expect(updateAiAgent(demo.id, { ...settings, ...demo })).resolves.toEqual({ ok: false, error: 'Support email looks like a placeholder (example.com / .example / demo@…). Use a real address or leave blank.' });
  expect(db.update).not.toHaveBeenCalled();
  db.permission.mockRejectedValue(new Error('denied'));
  db.findUnique.mockClear();
  await expect(updateAiAgent(demo.id, settings)).resolves.toEqual({ ok: false, code: 'not_saved', error: 'Changes were not saved. Check your access and try again.' });
  expect(db.findUnique).not.toHaveBeenCalled(); expect(db.update).not.toHaveBeenCalled();
  db.permission.mockResolvedValue(undefined); db.update.mockRejectedValueOnce(new Error('SENTINEL_INTERNAL_ERROR'));
  await expect(updateAiAgent(demo.id, { ...settings, supportEmail: null })).resolves.toEqual({ ok: false, error: 'Save could not be confirmed. Your changes may or may not have been saved; check the current value before retrying.' });
  expect(db.update).toHaveBeenCalledTimes(1);
});
