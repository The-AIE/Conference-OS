/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from 'vitest';
const findMany = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: { registrationAnswer: { findMany } } }));
import answersReport from '@/lib/reports/definitions/registration-answers.runner';
import needsReport from '@/lib/reports/definitions/special-needs-roster.runner';
const context = { eventId: 'event_1', timezone: 'UTC', filters: {} };
const row = (id: string, label: string, value: string) => ({
  id, registrationId: 'reg_1', questionId: id, value, question: { label }, createdAt: new Date('2026-01-01'),
  registration: { firstName: 'Test', lastName: 'Attendee', email: '', ticketType: { name: 'General' } },
});
it('keeps other report rows when a sensitive row is corrupt and preserves non-sensitive prefix text (#534)', async () => {
  findMany.mockResolvedValue([row('bad', 'Dietary needs', 'enc:v1:AAAA'), row('shirt', 'T-shirt size', 'enc:v1:AAAA'), row('good', 'Dietary needs', 'vegan')]);
  const result = await answersReport(context);
  expect(result.rows.map(r => r.answer)).toEqual(['', 'enc:v1:AAAA', 'vegan']);
});
it('keeps the special-needs roster usable when one sensitive row is corrupt (#534)', async () => {
  findMany.mockResolvedValue([row('bad', 'Dietary needs', 'enc:v1:AAAA'), row('good', 'Dietary needs', 'vegan')]);
  const result = await needsReport(context);
  expect(JSON.stringify(result.rows)).toContain('vegan');
  expect(JSON.stringify(result.rows)).not.toContain('enc:v1:');
});
