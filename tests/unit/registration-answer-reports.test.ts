/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
beforeEach(() => vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64')));
afterEach(() => vi.unstubAllEnvs());
const findMany = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { registrationAnswer: { findMany } } }));
import answersReport from '@/lib/reports/definitions/registration-answers.runner';
import needsReport from '@/lib/reports/definitions/special-needs-roster.runner';
const context = { eventId: 'event_1', timezone: 'UTC', filters: {} };
const row = (id: string, label: string, value: unknown) => ({
  id, registrationId: 'reg_1', questionId: id, value, question: { label }, createdAt: new Date('2026-01-01'),
  registration: { firstName: 'Test', lastName: 'Attendee', email: '', ticketType: { name: 'General' } },
});
it('keeps other report rows and marks unreadable ciphertext (#534)', async () => {
  findMany.mockResolvedValue([row('bad', 'Dietary needs', { sealed: 'enc:v1:row:AAAA' }), row('shirt', 'T-shirt size', { sealed: 'enc:v1:row:AAAA' }), row('good', 'Dietary needs', 'vegan'), row('legacy', 'T-shirt size', 'enc:v1:typed text')]);
  const result = await answersReport(context);
  expect(result.rows.map(r => r.answer)).toEqual(['[unreadable answer — contact organizer]', '[unreadable answer — contact organizer]', 'vegan', 'enc:v1:typed text']);
});
it('keeps the special-needs roster usable when one sensitive row is corrupt (#534)', async () => {
  findMany.mockResolvedValue([row('bad', 'Dietary needs', { sealed: 'enc:v1:row:AAAA' }), row('good', 'Dietary needs', 'vegan')]);
  const result = await needsReport(context);
  expect(result.rows).toHaveLength(2);
  expect(JSON.stringify(result.rows)).toContain('[unreadable answer — contact organizer]');
  expect(JSON.stringify(result.rows)).toContain('vegan');
  expect(JSON.stringify(result.rows)).not.toContain('enc:v1:');
});
