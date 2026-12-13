/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { AuditedChange } from '../services/audited-write';
import { committedWrite, receiptChanges } from './receipt';
import { RoomType } from '@prisma/client';
import { z } from 'zod';
import { VenueValidationError } from '@/lib/services/venue-validation';
import { crmWriteIsDryRun } from '@/lib/mcp-crm';
import { listEventRooms, listEventVenues, writeVenueEntity } from '@/lib/services/venues';
import { auditLogCreateData, type McpInputSchema, type ToolDescriptor, makeDef } from './_shared';

const text = { type: 'string', maxLength: 200 };
const nullableText = { type: ['string', 'null'], maxLength: 2000 };
const venueFields = {
  name: text, address: text, city: text, state: text, zip: text,
  country: text, website: nullableText, mapUrl: nullableText, parkingInfo: nullableText,
  accessibilityInfo: nullableText, emergencyContact: nullableText, floorPlanUrl: nullableText,
};
const roomFields = {
  name: text, capacity: { type: ['integer', 'null'], minimum: 1, maximum: 2147483647, description: 'Positive integer or null (unlimited).' },
  softCapacity: { type: ['integer', 'null'], minimum: 1, maximum: 2147483647, description: 'Positive integer or null; cannot exceed a set capacity.' },
  roomType: { type: 'string', enum: Object.values(RoomType), description: `${Object.values(RoomType).join(', ')}.` },
  floor: nullableText, building: nullableText, avEquipment: { type: ['object', 'array', 'null'] },
  accessibleEntrance: { type: 'boolean', description: 'Defaults to true on create; omission preserves the value on update.' }, notes: nullableText, isActive: { type: 'boolean' },
};
const flags = { dryRun: { type: 'boolean' }, confirm: { type: 'boolean' } };
const selectors = z.object({ eventId: z.string().trim().min(1).max(200).optional(), venueId: z.string().trim().min(1).max(200).optional() }).strict();
const flagSchema = z.object({ dryRun: z.boolean().optional(), confirm: z.boolean().optional() })
  .refine(value => !(value.dryRun === true && value.confirm === true) && !Object.values(value).some(flag => flag === undefined));

function readTool(name: 'list_venues' | 'list_rooms'): ToolDescriptor {
  const rooms = name === 'list_rooms';
  const description = 'Read only the targeted event’s linked venue' + (rooms ? ' rooms' : '') + '. Event-scoped keys inherit their event. System-wide keys must supply eventId. No Wi-Fi password or booth data.';
  return {
    tier: 'event', write: false,
    def: makeDef(name, description, { type: 'object', properties: { eventId: text, ...(rooms ? { venueId: { ...text, description: 'Optional ownership check for event-scoped keys only. System-wide keys must use eventId instead. Cannot be combined with eventId.' } } : {}) } }, description, 'event', false),
    handler: async (params, _ctx, eventId) => {
      const parsed = selectors.safeParse(params);
      if (!parsed.success) throw new Error('VALIDATION: Invalid or unknown selector fields.');
      if (parsed.data.eventId !== undefined && parsed.data.venueId !== undefined) throw new Error('VALIDATION: Supply eventId or venueId, not both.');
      if (!rooms && parsed.data.venueId !== undefined) throw new Error('VALIDATION: list_venues accepts eventId only.');
      const targetEventId = parsed.data.eventId ?? eventId;
      if (!targetEventId) throw new Error('VALIDATION: eventId is required.');
      try {
        return await (rooms ? listEventRooms(targetEventId, parsed.data.venueId) : listEventVenues(targetEventId));
      } catch (error) {
        if (error instanceof Error && ['Event not found.', 'Venue not found.'].includes(error.message)) throw error;
        throw new Error('Failed to read venues.');
      }
    },
  };
}
function writeTool(entity: 'venue' | 'room', create: boolean): ToolDescriptor {
  const name = `${create ? 'create' : 'update'}_${entity}`;
  const description = `${create ? 'Create a new' : 'Partially update a'} shared ${entity}. Last-write-wins updates; no version precondition. Requires an unscoped cos_admin API key. Omitted flags preview; dryRun false or confirm true applies; true/true is invalid. Omitted fields preserve values on update; null clears nullable fields. No writable Wi-Fi or booth fields.`;
  const fields = entity === 'venue' ? venueFields : roomFields;
  const inputSchema: McpInputSchema = { type: 'object', properties: {
    ...fields, ...flags, ...(create ? {} : { id: text }),
    ...(entity === 'room' ? { venueId: { type: 'string', description: create ? 'Venue owning this room.' : 'Optional ownership check; cannot move a room.' } } : {}),
  }, required: create ? entity === 'venue' ? ['name', 'address', 'city', 'state', 'zip'] : ['venueId', 'name', 'roomType'] : ['id'] };
  return {
    tier: 'system', write: true, noEventTarget: true,
    def: makeDef(name, description, inputSchema, description, 'system', true),
    handler: async (params, ctx) => {
      const flags = flagSchema.safeParse(params);
      if (!flags.success) throw new Error('VALIDATION: dryRun and confirm must be booleans and cannot both be true.');
      const { dryRun: _dryRun, confirm: _confirm, ...input } = params;
      try {
        const captured: { outcome?: AuditedChange } = {};
        const business = await writeVenueEntity(entity, create, input, crmWriteIsDryRun(flags.data), (id, diff) =>
          auditLogCreateData(ctx, `MCP_${name.toUpperCase()}`, entity, id, diff), outcome => { captured.outcome = outcome; });
        const outcome = captured.outcome;
        return outcome ? committedWrite(business, outcome.audit, receiptChanges(outcome.changed, [...Object.keys(fields), ...(entity === 'room' ? ['venueId'] : [])])) : business;
      } catch (error) {
        if (error instanceof VenueValidationError) throw new Error(error.machineMessage());
        if (error instanceof Error && ['Venue not found.', 'Room not found.'].includes(error.message)) throw error;
        throw new Error(`Failed to save ${entity}.`);
      }
    },
  };
}
export const MCP_VENUE_TOOLS: ToolDescriptor[] = [
  readTool('list_venues'), readTool('list_rooms'),
  writeTool('venue', true), writeTool('venue', false), writeTool('room', true), writeTool('room', false),
];
