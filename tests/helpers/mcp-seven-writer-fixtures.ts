/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// This inventory covers only the seven writers published in #224's first unit.
export const SEVEN_WRITERS = ["create_track", "create_speaker", "unlink_speaker_from_session", "create_venue", "update_venue", "create_room", "update_room"] as const;
export const UNAUDITED_NOOPS = ["create_track", "create_speaker", "unlink_speaker_from_session", "update_venue", "update_room"] as const;
export const SPEAKER_FIELDS = ["bio", "clerkUserId", "company", "displayOrder", "imageUrl", "linkedinUrl", "name", "sessionId", "title"];
export const PRIVATE_VALUES = ["supplied-subject", "supplied-secret", "supplied-key", "supplied-token", ["receipt", "example.invalid"].join("@"), ["+1", "202", "555", "0119"].join(""), ["postgresql", "://", "fixture", "@", "invalid", "/fixture"].join("")];
export const PRIVATE_TEXT = PRIVATE_VALUES.join(" ");
export type FixtureIds = { event: string; createSession: string; unlinkSession: string; speaker: string; venue: string; room: string };
export function sevenWriterFixtures(ids: FixtureIds) {
  return [
    { tool: "create_track", entity: "track", action: "MCP_CREATE_TRACK", args: { eventId: ids.event, name: "New track", description: PRIVATE_TEXT, confirm: true }, fields: ["description", "eventId", "icon", "listed", "marketingDescription", "name", "orderIndex", "seedBatch"] },
    { tool: "create_speaker", entity: "session_speaker", action: "MCP_CREATE_SESSION_SPEAKER", args: { eventId: ids.event, sessionId: ids.createSession, name: "New speaker", bio: PRIVATE_TEXT, dryRun: false }, fields: SPEAKER_FIELDS },
    { tool: "unlink_speaker_from_session", entity: "session_speaker", action: "MCP_DELETE_SESSION_SPEAKER", args: { eventId: ids.event, sessionSpeakerId: ids.speaker, dryRun: false }, fields: [] },
    { tool: "create_venue", entity: "venue", action: "MCP_CREATE_VENUE", args: { name: "New venue", address: "Street", city: "City", state: "State", zip: "12345", parkingInfo: PRIVATE_TEXT, confirm: true }, fields: ["address", "city", "country", "name", "parkingInfo", "state", "zip"] },
    { tool: "update_venue", entity: "venue", action: "MCP_UPDATE_VENUE", args: { id: ids.venue, name: "Changed venue", parkingInfo: PRIVATE_TEXT, website: null, confirm: true }, fields: ["name", "parkingInfo", "website"] },
    { tool: "create_room", entity: "room", action: "MCP_CREATE_ROOM", args: { venueId: ids.venue, name: "New room", roomType: "BREAKOUT", avEquipment: { privateNestedKey: PRIVATE_TEXT }, confirm: true }, fields: ["accessibleEntrance", "avEquipment", "capacity", "isActive", "name", "roomType", "softCapacity", "venueId"] },
    { tool: "update_room", entity: "room", action: "MCP_UPDATE_ROOM", args: { id: ids.room, notes: PRIVATE_TEXT, avEquipment: null, confirm: true }, fields: ["avEquipment", "notes"] },
  ] as const;
}
