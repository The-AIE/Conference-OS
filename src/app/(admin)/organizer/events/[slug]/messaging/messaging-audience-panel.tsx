'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { CheckCircle2, Mail, MessageSquare, Search, Send, Users } from 'lucide-react';
import {
  AUDIENCE_GROUP_KINDS,
  MAX_BROADCAST_RECIPIENTS,
  type AudienceGroupKind,
  type BroadcastChannel,
  type CheckedInFilter,
  type MessageableVolunteerStatus,
} from '@/lib/broadcasts';
import {
  TICKET_ROLE_KINDS,
  TICKET_ROLE_LABELS,
  normalizeTicketRoleKind,
  ticketRoleBadgeLabel,
} from '@/lib/ticket-role';
import type {
  MessagingAudienceGroupCounts,
  MessagingSavedSegment,
  MessagingSponsorTier,
  MessagingTicketType,
} from './messaging-client-types';
import type { MessagingClientController } from './use-messaging-client';
const GROUP_LABELS: Record<AudienceGroupKind, string> = {
  attendees: 'Attendees',
  sponsors: 'Sponsors',
  volunteers: 'Volunteers',
};
const VOLUNTEER_STATUS_OPTIONS: {
  value: MessageableVolunteerStatus;
  label: string;
}[] = [
  { value: 'SIGNED_UP', label: 'Signed up' },
  { value: 'CONFIRMED', label: 'Confirmed' },
];
const STATUS_OPTIONS = [
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'CHECKED_IN', label: 'Checked in' },
  { value: 'PENDING', label: 'Pending' },
];
interface MessagingAudiencePanelProps {
  controller: MessagingClientController;
  ticketTypes: MessagingTicketType[];
  sponsorTiers: MessagingSponsorTier[];
  groupCounts: MessagingAudienceGroupCounts;
  savedSegments: MessagingSavedSegment[];
  emailEnabled: boolean;
  smsEnabled: boolean;
}
export function MessagingAudiencePanel({
  controller,
  ticketTypes,
  sponsorTiers,
  groupCounts,
  savedSegments,
  emailEnabled,
  smsEnabled,
}: MessagingAudiencePanelProps) {
  const {
    channel,
    setChannel,
    mode,
    setMode,
    groups,
    ticketTypeIds,
    statuses,
    checkedIn,
    setCheckedIn,
    individualIds,
    sponsorTierIds,
    volunteerStatuses,
    savedSegmentId,
    setSavedSegmentId,
    search,
    setSearch,
    pickerRows,
    pickerCursor,
    pickerHasMore,
    pickerLoading,
    countsLoading,
    wantsSms,
    selectedSavedSegment,
    includeAttendees,
    includeSponsors,
    includeVolunteers,
    recipientCount,
    smsEligible,
    overRecipientCap,
    toggleGroup,
    toggleTicketRole,
    toggleTicketType,
    toggleStatus,
    toggleIndividual,
    toggleSponsorTier,
    toggleVolunteerStatus,
    loadMorePicker,
  } = controller;
  const channelButton = (value: BroadcastChannel, label: string, Icon: typeof Mail) => {
    const disabled =
      (value === 'EMAIL' && !emailEnabled) ||
      (value === 'SMS' && !smsEnabled) ||
      (value === 'BOTH' && (!emailEnabled || !smsEnabled));
    const selected = channel === value;
    return (
      <button
        key={value}
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => setChannel(value)}
        disabled={disabled}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium border transition ${
          selected
            ? 'bg-blue-600 border-blue-500 text-white'
            : 'bg-gray-800 border-gray-700 text-gray-300 hover:border-gray-600'
        } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
      >
        <Icon className="h-4 w-4" aria-hidden="true" /> {label}
      </button>
    );
  };
  return (
    <div className="space-y-6">
      <div className="bg-gray-800 rounded-lg p-6 space-y-4">
        <h2 id="broadcast-channel-heading" className="text-lg font-semibold">
          Channel
        </h2>
        <div
          role="radiogroup"
          aria-labelledby="broadcast-channel-heading"
          className="flex flex-wrap gap-2"
        >
          {channelButton('EMAIL', 'Email', Mail)}
          {channelButton('SMS', 'Text', MessageSquare)}
          {channelButton('BOTH', 'Email + Text', Send)}
        </div>
        {wantsSms && (
          <p className="text-xs text-gray-400">
            SMS is limited to operational event updates covered by the attendee
            opt-in. Promotional texting requires the granular preferences tracked
            in the compliance backlog.
          </p>
        )}
      </div>
      <div className="bg-gray-800 rounded-lg p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 id="broadcast-audience-heading" className="text-lg font-semibold">
            Audience
          </h2>
          <div
            role="radiogroup"
            aria-label="Audience mode"
            className="flex rounded-lg overflow-hidden border border-gray-700 text-sm"
          >
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'segment'}
              onClick={() => setMode('segment')}
              className={`px-3 py-1.5 ${mode === 'segment' ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300'}`}
            >
              By class
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'saved_segment'}
              onClick={() => setMode('saved_segment')}
              className={`px-3 py-1.5 ${mode === 'saved_segment' ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300'}`}
            >
              Saved segment
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'individual'}
              onClick={() => setMode('individual')}
              className={`px-3 py-1.5 ${mode === 'individual' ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300'}`}
            >
              Individuals
            </button>
          </div>
        </div>
        {mode === 'saved_segment' ? (
          <div className="space-y-3">
            {savedSegments.length === 0 ? (
              <p className="text-sm text-gray-400">
                No saved segments for this event yet. Create one from the segments
                manager, or use By class / Individuals.
              </p>
            ) : (
              <>
                <label
                  htmlFor="broadcast-saved-segment"
                  className="block text-sm text-gray-400"
                >
                  Saved segment
                </label>
                <select
                  id="broadcast-saved-segment"
                  value={savedSegmentId}
                  onChange={(event) => setSavedSegmentId(event.target.value)}
                  className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {savedSegments.map((segment) => (
                    <option key={segment.id} value={segment.id}>
                      {segment.name} ({segment.recipientCount})
                    </option>
                  ))}
                </select>
                {selectedSavedSegment?.compileError ? (
                  <p className="text-sm text-red-300" role="alert">
                    This segment filter is invalid:{' '}
                    {selectedSavedSegment.compileError}
                  </p>
                ) : (
                  <p className="text-xs text-gray-500">
                    Recipient count is computed from the segment&apos;s compiled
                    filter (messageable statuses only).
                  </p>
                )}
              </>
            )}
          </div>
        ) : mode === 'segment' ? (
          <div className="space-y-5">
            <div>
              <p id="broadcast-groups-label" className="text-sm text-gray-400 mb-2">
                Recipient groups
              </p>
              <div
                role="group"
                aria-labelledby="broadcast-groups-label"
                className="flex flex-wrap gap-2"
              >
                {AUDIENCE_GROUP_KINDS.map((kind) => {
                  const pressed = groups.includes(kind);
                  return (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => toggleGroup(kind)}
                      className={`px-3 py-1.5 rounded text-xs font-medium border ${
                        pressed
                          ? 'bg-blue-600 border-blue-500 text-white'
                          : 'bg-gray-900 border-gray-700 text-gray-300'
                      }`}
                    >
                      {GROUP_LABELS[kind]}
                      <span className="ml-1 text-gray-300/80">
                        ({groupCounts[kind]})
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-gray-500 mt-2">
                Sponsors and volunteers are email-only (no SMS consent on those
                contacts). Overlapping emails are deduped once.
              </p>
            </div>
            {includeAttendees && (
              <div>
                <p id="broadcast-classes-label" className="text-sm text-gray-400 mb-2">Classes (ticket types) — none selected = everyone</p>
                <div
                  role="group"
                  aria-label="Select ticket classes by role"
                  className="mb-3 flex flex-wrap gap-2"
                >
                  {TICKET_ROLE_KINDS.filter((role) => role !== 'ATTENDEE').map(
                    (role) => {
                      const idsForRole = ticketTypes
                        .filter(
                          (ticketType) =>
                            normalizeTicketRoleKind(ticketType.roleKind) === role ||
                            (role === 'VENDOR' && ticketType.isVendor)
                        )
                        .map((ticketType) => ticketType.id);
                      if (idsForRole.length === 0) return null;
                      const allSelected = idsForRole.every((id) =>
                        ticketTypeIds.includes(id)
                      );
                      return (
                        <button
                          key={role}
                          type="button"
                          aria-pressed={allSelected}
                          onClick={() => toggleTicketRole(idsForRole)}
                          className={`px-3 py-1 rounded text-xs font-medium border ${
                            allSelected
                              ? 'bg-purple-700 border-purple-500 text-white'
                              : 'bg-gray-900 border-gray-700 text-gray-300'
                          }`}
                        >
                          {TICKET_ROLE_LABELS[role]}
                          <span className="ml-1 text-gray-400">
                            ({idsForRole.length})
                          </span>
                        </button>
                      );
                    }
                  )}
                </div>
                <div
                  role="group"
                  aria-labelledby="broadcast-classes-label"
                  className="space-y-2"
                >
                  {ticketTypes.map((ticketType) => {
                    const role = normalizeTicketRoleKind(
                      ticketType.roleKind ??
                        (ticketType.isVendor ? 'VENDOR' : 'ATTENDEE')
                    );
                    const roleLabel =
                      ticketRoleBadgeLabel(role) ??
                      (ticketType.isVendor ? TICKET_ROLE_LABELS.VENDOR : null);
                    return (
                      <label
                        key={ticketType.id}
                        className="flex items-center gap-3 text-sm cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={ticketTypeIds.includes(ticketType.id)}
                          onChange={() => toggleTicketType(ticketType.id)}
                          className="rounded"
                        />
                        <span className="flex-1">{ticketType.name}</span>
                        {roleLabel ? (
                          <span className="text-xs bg-purple-900 text-purple-200 px-2 py-0.5 rounded">
                            {roleLabel}
                          </span>
                        ) : null}
                        {ticketType.isVirtual && (
                          <span className="text-xs bg-gray-700 text-gray-300 px-2 py-0.5 rounded">
                            Virtual
                          </span>
                        )}
                        <span className="text-gray-500">
                          {ticketType.activeCount ?? 0}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            {includeAttendees && (
              <div>
                <p id="broadcast-status-label" className="text-sm text-gray-400 mb-2">Status — none selected = all active</p>
                <div
                  role="group"
                  aria-labelledby="broadcast-status-label"
                  className="flex flex-wrap gap-2"
                >
                  {STATUS_OPTIONS.map((status) => {
                    const pressed = statuses.includes(status.value);
                    return (
                      <button
                        key={status.value}
                        type="button"
                        aria-pressed={pressed}
                        onClick={() => toggleStatus(status.value)}
                        className={`px-3 py-1 rounded text-xs font-medium border ${
                          pressed
                            ? 'bg-blue-600 border-blue-500'
                            : 'bg-gray-900 border-gray-700 text-gray-300'
                        }`}
                      >
                        {status.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {includeAttendees && (
              <div>
                <p id="broadcast-checkin-label" className="text-sm text-gray-400 mb-2">
                  Check-in
                </p>
                <div
                  role="radiogroup"
                  aria-labelledby="broadcast-checkin-label"
                  className="flex flex-wrap gap-2"
                >
                  {(
                    [
                      ['all', 'Everyone'],
                      ['checked_in', 'Checked in'],
                      ['not_checked_in', 'Not checked in'],
                    ] as [CheckedInFilter, string][]
                  ).map(([value, label]) => {
                    const selected = checkedIn === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setCheckedIn(value)}
                        className={`px-3 py-1 rounded text-xs font-medium border ${
                          selected
                            ? 'bg-blue-600 border-blue-500'
                            : 'bg-gray-900 border-gray-700 text-gray-300'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {includeSponsors && (
              <div>
                <p id="broadcast-sponsor-tiers-label" className="text-sm text-gray-400 mb-2">Sponsor tiers — none selected = all sponsors</p>
                {sponsorTiers.length === 0 ? (
                  <p className="text-sm text-gray-500">
                    No sponsor tiers on this event yet.
                  </p>
                ) : (
                  <div
                    role="group"
                    aria-labelledby="broadcast-sponsor-tiers-label"
                    className="space-y-2"
                  >
                    {sponsorTiers.map((tier) => (
                      <label
                        key={tier.id}
                        className="flex items-center gap-3 text-sm cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={sponsorTierIds.includes(tier.id)}
                          onChange={() => toggleSponsorTier(tier.id)}
                          className="rounded"
                        />
                        <span className="flex-1">{tier.name}</span>
                        <span className="text-gray-500">{tier.contactCount}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
            {includeVolunteers && (
              <div>
                <p id="broadcast-volunteer-status-label" className="text-sm text-gray-400 mb-2">Volunteer status — none selected = active</p>
                <div
                  role="group"
                  aria-labelledby="broadcast-volunteer-status-label"
                  className="flex flex-wrap gap-2"
                >
                  {VOLUNTEER_STATUS_OPTIONS.map((status) => {
                    const pressed = volunteerStatuses.includes(status.value);
                    return (
                      <button
                        key={status.value}
                        type="button"
                        aria-pressed={pressed}
                        onClick={() => toggleVolunteerStatus(status.value)}
                        className={`px-3 py-1 rounded text-xs font-medium border ${
                          pressed
                            ? 'bg-blue-600 border-blue-500'
                            : 'bg-gray-900 border-gray-700 text-gray-300'
                        }`}
                      >
                        {status.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="relative">
              <Search
                className="absolute left-3 top-2.5 h-4 w-4 text-gray-500"
                aria-hidden="true"
              />
              <input
                aria-label="Search attendees by name or email"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name or email..."
                className="w-full bg-gray-900 border border-gray-700 rounded-lg pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div
              role="group"
              aria-label="Individual recipients"
              className="max-h-72 overflow-y-auto divide-y divide-gray-700 border border-gray-700 rounded-lg"
            >
              {pickerRows.map((attendee) => (
                <label
                  key={attendee.id}
                  className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-700/50"
                >
                  <input
                    type="checkbox"
                    checked={individualIds.has(attendee.id)}
                    onChange={() => toggleIndividual(attendee)}
                    className="rounded"
                  />
                  <span className="flex-1">
                    <span className="block">{attendee.name}</span>
                    <span className="block text-xs text-gray-500">
                      {attendee.email}
                    </span>
                  </span>
                  {attendee.smsEligible && (
                    <MessageSquare
                      className="h-3.5 w-3.5 text-green-400"
                      aria-hidden="true"
                    />
                  )}
                  {attendee.checkedIn && (
                    <CheckCircle2
                      className="h-3.5 w-3.5 text-blue-400"
                      aria-hidden="true"
                    />
                  )}
                </label>
              ))}
              {pickerRows.length === 0 && !pickerLoading && (
                <p className="px-3 py-6 text-center text-gray-500 text-sm">
                  No attendees found
                </p>
              )}
              {pickerLoading && (
                <p className="px-3 py-3 text-center text-gray-500 text-sm">
                  Loading…
                </p>
              )}
            </div>
            {pickerHasMore && (
              <button
                type="button"
                disabled={pickerLoading || !pickerCursor}
                onClick={() => void loadMorePicker()}
                className="w-full rounded-lg border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:bg-gray-800 disabled:opacity-50"
              >
                Load more
              </button>
            )}
            {individualIds.size > 0 && (
              <p className="text-xs text-gray-500">
                {individualIds.size} selected
              </p>
            )}
          </div>
        )}
        <div
          className="flex flex-col gap-2 pt-2 border-t border-gray-700 text-sm"
          aria-live="polite"
          aria-atomic="true"
          data-testid="broadcast-audience-live"
        >
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-blue-400" aria-hidden="true" />
              <span className="font-semibold">
                {countsLoading && mode === 'segment' ? '…' : recipientCount}
              </span>
              <span className="text-gray-400">recipients</span>
            </div>
            {wantsSms && (
              <div className="flex items-center gap-2">
                <MessageSquare
                  className="h-4 w-4 text-green-400"
                  aria-hidden="true"
                />
                <span className="font-semibold">
                  {countsLoading && mode === 'segment' ? '…' : smsEligible}
                </span>
                <span className="text-gray-400">SMS-eligible (opted in)</span>
              </div>
            )}
          </div>
          {overRecipientCap && (
            <p className="text-sm text-amber-300" role="alert">
              Over the synchronous send cap of {MAX_BROADCAST_RECIPIENTS}. Narrow
              this audience before sending.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
