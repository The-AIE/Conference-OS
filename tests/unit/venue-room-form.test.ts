/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma, type Room } from '@prisma/client';
import { render, screen } from '../helpers/component-render';
const db = vi.hoisted(() => ({ room: { findFirst: vi.fn(), update: vi.fn() }, auditLog: { create: vi.fn() }, $transaction: vi.fn(), $queryRaw: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn(), requireSiteAdmin: vi.fn() }));
import { writeVenueEntity } from '@/lib/services/venues';
import { RoomForm } from '@/app/(admin)/organizer/venues/room-form';
let stored: Room;
beforeEach(() => {
  vi.resetAllMocks();
  stored = { id: 'r', venueId: 'v', name: 'Room', roomType: 'BREAKOUT', capacity: 20, softCapacity: 10, notes: null, avEquipment: null } as Room;
  db.room.findFirst.mockImplementation(async () => ({ ...stored }));
  db.room.update.mockImplementation(async ({ data }) => { stored = { ...stored, ...data, avEquipment: data.avEquipment === Prisma.DbNull ? null : data.avEquipment }; return stored; });
  db.$transaction.mockImplementation(async fn => fn(db));
});
it.each([
  { SCREEN: true, PROJECTOR: false, custom: { channels: [1, 2] } },
  ['SCREEN', 'CUSTOM', { nested: ['keep'] }],
  null,
])('preserves MCP equipment %j through an unrelated organizer edit', async avEquipment => {
  await writeVenueEntity('room', false, { id: 'r', avEquipment }, false, id => ({ actorType: 'AGENT', actorId: 'test-principal', action: 'MCP_UPDATE_ROOM', entityId: id, entityType: 'room' }));
  const onSuccess = vi.fn();
  render(createElement(RoomForm, { room: stored, venueId: 'v', onSuccess, onCancel: vi.fn() }));
  expect((screen.getByLabelText('SCREEN') as HTMLInputElement).checked).toBe(avEquipment !== null);
  fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Unrelated edit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update Room' }));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  expect(stored).toMatchObject({ notes: 'Unrelated edit', avEquipment });
});
it.each([
  [{ SCREEN: true, custom: { channels: [1, 2] } }, { SCREEN: false, custom: { channels: [1, 2] } }],
  [['SCREEN', 'CUSTOM', { nested: ['keep'] }], ['CUSTOM', { nested: ['keep'] }]],
] as const)('toggles equipment %j without losing other configuration', async (before, after) => {
  stored.avEquipment = JSON.parse(JSON.stringify(before));
  const onSuccess = vi.fn();
  render(createElement(RoomForm, { room: stored, venueId: 'v', onSuccess, onCancel: vi.fn() }));
  fireEvent.click(screen.getByLabelText('SCREEN'));
  fireEvent.click(screen.getByRole('button', { name: 'Update Room' }));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  expect(stored.avEquipment).toEqual(after);
});
