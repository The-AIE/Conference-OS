'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Mail,
  MessageSquare,
  Users,
  Send,
  Search,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  AudienceGroupKind,
  AudienceMode,
  BroadcastChannel,
  CheckedInFilter,
  MessageableVolunteerStatus,
} from '@/lib/broadcasts';
import { AUDIENCE_GROUP_KINDS, MAX_BROADCAST_RECIPIENTS } from '@/lib/broadcasts';
import {
  TICKET_ROLE_KINDS,
  TICKET_ROLE_LABELS,
  normalizeTicketRoleKind,
  ticketRoleBadgeLabel,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import RichTextEditor from '@/components/messaging/rich-text-editor';
import {
  previewBroadcastAudience,
  searchMessagingAttendees,
  sendBroadcast,
  sendTestBroadcast,
  type BroadcastAttendeeRow,
} from './actions';

interface TicketTypeLite {
  id: string;
  name: string;
  isVendor: boolean;
  isVirtual: boolean;
  roleKind?: TicketRoleKind | string;
  /** Active registration count from server groupBy (#450). */
  activeCount?: number;
}
interface SavedSegmentLite {
  id: string;
  name: string;
  recipientCount: number;
  smsEligibleCount: number;
  compileError: string | null;
}
/** Sponsor tier option for #178 filters — contactCount from server groupBy. */
interface SponsorTierLite {
  id: string;
  name: string;
  contactCount: number;
}
/** Aggregate group counts for UI toggles (#178) without shipping full contact tables. */
interface AudienceGroupCounts {
  attendees: number;
  sponsors: number;
  volunteers: number;
}
interface BroadcastLite {
  id: string;
  channel: string;
  subject: string | null;
  audienceLabel: string;
  recipientCount: number;
  emailSent: number;
  smsSent: number;
  failedCount: number;
  status: string;
  createdBy: string;
  sentAt: string | null;
  createdAt: string;
}

interface Props {
  event: { id: string; name: string; slug: string };
  ticketTypes: TicketTypeLite[];
  /** #178: tier filters for sponsor audience. */
  sponsorTiers: SponsorTierLite[];
  /** #178: live totals for recipient-group toggles (server aggregates). */
  groupCounts: AudienceGroupCounts;
  savedSegments: SavedSegmentLite[];
  broadcasts: BroadcastLite[];
  emailEnabled: boolean;
  smsEnabled: boolean;
  /** #21: show “also post to community” when Beehiiv Community integration is on. */
  communityPostAvailable?: boolean;
}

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

function hasMeaningfulMessageText(value: string): boolean {
  return value.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '').length > 0;
}

export default function MessagingClient({
  event,
  ticketTypes,
  sponsorTiers,
  groupCounts,
  savedSegments,
  broadcasts,
  emailEnabled,
  smsEnabled,
  communityPostAvailable = false,
}: Props) {
  const [channel, setChannel] = useState<BroadcastChannel>(() =>
    emailEnabled ? 'EMAIL' : smsEnabled ? 'SMS' : 'EMAIL'
  );
  const [postToCommunity, setPostToCommunity] = useState(false);
  const [mode, setMode] = useState<AudienceMode>('segment');
  /** Recipient groups for segment mode (#178). Default attendees only. */
  const [groups, setGroups] = useState<AudienceGroupKind[]>(['attendees']);
  const [ticketTypeIds, setTicketTypeIds] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [checkedIn, setCheckedIn] = useState<CheckedInFilter>('all');
  const [individualIds, setIndividualIds] = useState<Set<string>>(new Set());
  const [selectedIndividuals, setSelectedIndividuals] = useState<
    Map<string, BroadcastAttendeeRow>
  >(() => new Map());
  const [sponsorTierIds, setSponsorTierIds] = useState<string[]>([]);
  const [volunteerStatuses, setVolunteerStatuses] = useState<
    MessageableVolunteerStatus[]
  >([]);
  const [savedSegmentId, setSavedSegmentId] = useState<string>(
    () => savedSegments[0]?.id ?? ''
  );
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [pickerRows, setPickerRows] = useState<BroadcastAttendeeRow[]>([]);
  const [pickerCursor, setPickerCursor] = useState<string | null>(null);
  const [pickerHasMore, setPickerHasMore] = useState(false);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [segmentTotal, setSegmentTotal] = useState(0);
  const [segmentSmsEligible, setSegmentSmsEligible] = useState(0);
  const [countsLoading, setCountsLoading] = useState(false);
  const [subject, setSubject] = useState('');
  const [emailBodyHtml, setEmailBodyHtml] = useState('');
  const [emailBodyText, setEmailBodyText] = useState('');
  const [smsBody, setSmsBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const sendLock = useRef(false);
  const testLock = useRef(false);
  const requestIdRef = useRef<string | null>(null);
  const searchSeq = useRef(0);

  const wantsSms = channel === 'SMS' || channel === 'BOTH';
  const wantsEmail = channel === 'EMAIL' || channel === 'BOTH';
  const channelEnabled =
    (!wantsEmail || emailEnabled) && (!wantsSms || smsEnabled);

  const selectedSavedSegment = useMemo(
    () => savedSegments.find((segment) => segment.id === savedSegmentId) ?? null,
    [savedSegments, savedSegmentId]
  );

  // Debounce picker search so we don't hit the server on every keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  const loadPickerPage = useCallback(
    async (opts: { cursor?: string | null; append?: boolean; q?: string }) => {
      const seq = ++searchSeq.current;
      setPickerLoading(true);
      try {
        const res = await searchMessagingAttendees({
          eventId: event.id,
          slug: event.slug,
          search: opts.q ?? debouncedSearch,
          cursor: opts.cursor ?? null,
          pageSize: 50,
        });
        if (seq !== searchSeq.current) return;
        if (!res.success) {
          toast.error(res.error || 'Could not load attendees');
          return;
        }
        setPickerRows((prev) =>
          opts.append ? [...prev, ...res.rows] : res.rows
        );
        setPickerCursor(res.nextCursor);
        setPickerHasMore(res.hasMore);
      } catch {
        if (seq === searchSeq.current) {
          toast.error('Could not load attendees');
        }
      } finally {
        if (seq === searchSeq.current) setPickerLoading(false);
      }
    },
    [debouncedSearch, event.id, event.slug]
  );

  // Load first page when opening Individuals mode or when search changes.
  useEffect(() => {
    if (mode !== 'individual') return;
    setPickerRows([]);
    setPickerCursor(null);
    setPickerHasMore(false);
    void loadPickerPage({ cursor: null, append: false, q: debouncedSearch });
  }, [mode, debouncedSearch, loadPickerPage]);

  const includeAttendees = groups.includes('attendees');
  const includeSponsors = groups.includes('sponsors');
  const includeVolunteers = groups.includes('volunteers');

  // Live multi-source segment counts from the server (#450 + #178).
  // No full registration / sponsor / volunteer tables in the client.
  useEffect(() => {
    if (mode !== 'segment') return;
    let cancelled = false;
    setCountsLoading(true);
    const t = window.setTimeout(() => {
      void previewBroadcastAudience({
        eventId: event.id,
        slug: event.slug,
        audience: {
          mode: 'segment',
          groups,
          ticketTypeIds: includeAttendees ? ticketTypeIds : [],
          statuses: includeAttendees ? statuses : [],
          checkedIn: includeAttendees ? checkedIn : 'all',
          individualIds: [],
          savedSegmentId: null,
          sponsorTierIds: includeSponsors ? sponsorTierIds : [],
          volunteerStatuses: includeVolunteers ? volunteerStatuses : [],
        },
      })
        .then((res) => {
          if (cancelled) return;
          if (res.success) {
            setSegmentTotal(res.total);
            setSegmentSmsEligible(res.smsEligible);
          }
        })
        .finally(() => {
          if (!cancelled) setCountsLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [
    mode,
    groups,
    ticketTypeIds,
    statuses,
    checkedIn,
    sponsorTierIds,
    volunteerStatuses,
    includeAttendees,
    includeSponsors,
    includeVolunteers,
    event.id,
    event.slug,
  ]);

  const recipientCount =
    mode === 'saved_segment'
      ? (selectedSavedSegment?.recipientCount ?? 0)
      : mode === 'individual'
        ? individualIds.size
        : segmentTotal;

  const smsEligible =
    mode === 'saved_segment'
      ? (selectedSavedSegment?.smsEligibleCount ?? 0)
      : mode === 'individual'
        ? Array.from(selectedIndividuals.values()).filter((a) => a.smsEligible)
            .length
        : segmentSmsEligible;

  const overRecipientCap = recipientCount > MAX_BROADCAST_RECIPIENTS;

  const toggleGroup = (kind: AudienceGroupKind) => {
    setGroups((prev) => {
      if (prev.includes(kind)) {
        // Keep at least one group selected.
        if (prev.length === 1) return prev;
        return prev.filter((g) => g !== kind);
      }
      return AUDIENCE_GROUP_KINDS.filter(
        (g) => g === kind || prev.includes(g)
      ) as AudienceGroupKind[];
    });
  };

  const toggle = (arr: string[], set: (v: string[]) => void, id: string) => {
    set(arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);
  };

  const toggleIndividual = (row: BroadcastAttendeeRow) => {
    setIndividualIds((prev) => {
      const next = new Set(prev);
      if (next.has(row.id)) next.delete(row.id);
      else next.add(row.id);
      return next;
    });
    setSelectedIndividuals((prev) => {
      const next = new Map(prev);
      if (next.has(row.id)) next.delete(row.id);
      else next.set(row.id, row);
      return next;
    });
  };

  function buildAudienceLabel(): string {
    if (mode === 'individual') {
      return `Individual selection (${recipientCount})`;
    }
    if (mode === 'saved_segment') {
      const name = selectedSavedSegment?.name?.trim() || 'Saved segment';
      return `Segment: ${name} (${recipientCount})`;
    }
    const groupParts: string[] = [];
    if (includeAttendees) {
      const parts: string[] = [];
      if (ticketTypeIds.length) {
        const names = ticketTypes
          .filter((t) => ticketTypeIds.includes(t.id))
          .map((t) => t.name);
        parts.push(names.join(', '));
      } else {
        parts.push('All classes');
      }
      if (statuses.length) parts.push(statuses.join('/'));
      if (checkedIn === 'checked_in') parts.push('checked-in');
      if (checkedIn === 'not_checked_in') parts.push('not checked-in');
      groupParts.push(
        groups.length === 1
          ? parts.join(' · ')
          : `Attendees: ${parts.join(' · ')}`
      );
    }
    if (includeSponsors) {
      const tierLabel = sponsorTierIds.length
        ? sponsorTiers
            .filter((t) => sponsorTierIds.includes(t.id))
            .map((t) => t.name)
            .join(', ')
        : 'all tiers';
      groupParts.push(`Sponsors (${tierLabel})`);
    }
    if (includeVolunteers) {
      const statusLabel = volunteerStatuses.length
        ? volunteerStatuses.join('/')
        : 'active';
      groupParts.push(`Volunteers (${statusLabel})`);
    }
    return groupParts.join(' + ') || `Audience (${recipientCount})`;
  }

  async function handleSend() {
    if (sendLock.current) return;
    if (mode === 'saved_segment' && !savedSegmentId) {
      toast.error('Choose a saved segment');
      return;
    }
    if (mode === 'saved_segment' && selectedSavedSegment?.compileError) {
      toast.error(
        selectedSavedSegment.compileError ||
          'This saved segment has an invalid filter'
      );
      return;
    }
    if (mode === 'segment' && groups.length === 0) {
      toast.error('Choose at least one recipient group');
      return;
    }
    if (recipientCount === 0) {
      toast.error('No recipients match this audience');
      return;
    }
    if (overRecipientCap) {
      toast.error(
        `This audience matches more than ${MAX_BROADCAST_RECIPIENTS} recipients. Narrow the filters and try again.`
      );
      return;
    }
    const messageText = wantsEmail ? emailBodyText : smsBody;
    if (!hasMeaningfulMessageText(messageText)) {
      toast.error('Write a message first');
      return;
    }
    if (messageText.length > 20_000) {
      toast.error('Message body must be 20,000 text characters or fewer');
      return;
    }
    if (wantsEmail && !subject.trim()) {
      toast.error('Add a subject for the email');
      return;
    }
    const label = buildAudienceLabel();
    const recap =
      channel === 'SMS'
        ? `Text ${smsEligible} opted-in recipient(s)?`
        : channel === 'BOTH'
          ? `Email ${recipientCount} and text ${smsEligible} opted-in recipient(s)?`
          : `Email ${recipientCount} recipient(s)?`;
    if (!confirm(`${recap}\n\nAudience: ${label}`)) return;

    sendLock.current = true;
    setSending(true);
    try {
      const requestId = requestIdRef.current ?? crypto.randomUUID();
      requestIdRef.current = requestId;
      const res = await sendBroadcast({
        requestId,
        eventId: event.id,
        slug: event.slug,
        channel,
        subject: subject.trim() || undefined,
        body: wantsEmail ? emailBodyHtml : smsBody,
        bodyFormat: wantsEmail ? 'html' : 'plain',
        smsBody: wantsEmail && wantsSms ? smsBody.trim() || undefined : undefined,
        postToCommunity: communityPostAvailable && postToCommunity,
        audience: {
          mode,
          groups: mode === 'segment' ? groups : undefined,
          ticketTypeIds:
            mode === 'segment' && includeAttendees ? ticketTypeIds : undefined,
          statuses:
            mode === 'segment' && includeAttendees ? statuses : undefined,
          checkedIn:
            mode === 'segment' && includeAttendees ? checkedIn : undefined,
          individualIds:
            mode === 'individual' ? Array.from(individualIds) : undefined,
          savedSegmentId: mode === 'saved_segment' ? savedSegmentId : undefined,
          sponsorTierIds:
            mode === 'segment' && includeSponsors ? sponsorTierIds : undefined,
          volunteerStatuses:
            mode === 'segment' && includeVolunteers
              ? volunteerStatuses
              : undefined,
        },
      });
      requestIdRef.current = null;
      if (res.success) {
        toast.success(
          `Sent — ${res.emailSent ?? 0} email, ${res.smsSent ?? 0} SMS` +
            (res.failed ? `, ${res.failed} failed` : '')
        );
        if (res.smsSkippedUnconfigured)
          toast.error('SMS was requested but Twilio is not configured.');
        if (res.communityPostStatus === 'posted') {
          toast.success(res.communityPostMessage || 'Posted to community');
        } else if (
          communityPostAvailable &&
          postToCommunity &&
          res.communityPostStatus === 'skipped'
        ) {
          toast.message(
            `Community post skipped: ${res.communityPostMessage || 'not available'}`
          );
        } else if (res.communityPostStatus === 'error') {
          toast.error(
            res.communityPostMessage || 'Community post failed (broadcast still sent)'
          );
        }
        setSubject('');
        setEmailBodyHtml('');
        setEmailBodyText('');
        setSmsBody('');
        setPostToCommunity(false);
      } else {
        toast.error(res.error || 'Send failed');
      }
    } catch {
      toast.error('Send failed');
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }

  async function handleSendTest() {
    if (testLock.current) return;
    if (!subject.trim()) {
      toast.error('Add a subject for the email');
      return;
    }
    if (!hasMeaningfulMessageText(emailBodyText)) {
      toast.error('Write an email message first');
      return;
    }
    if (emailBodyText.length > 20_000) {
      toast.error('Message body must be 20,000 text characters or fewer');
      return;
    }

    testLock.current = true;
    setSendingTest(true);
    try {
      const result = await sendTestBroadcast({
        eventId: event.id,
        slug: event.slug,
        subject,
        body: emailBodyHtml,
        bodyFormat: 'html',
      });
      if (result.success) toast.success('Test email sent to your account');
      else toast.error(result.error || 'Test email failed');
    } catch {
      toast.error('Test email failed');
    } finally {
      testLock.current = false;
      setSendingTest(false);
    }
  }

  const chBtn = (val: BroadcastChannel, label: string, Icon: typeof Mail) => {
    const disabled =
      (val === 'EMAIL' && !emailEnabled) ||
      (val === 'SMS' && !smsEnabled) ||
      (val === 'BOTH' && (!emailEnabled || !smsEnabled));
    const selected = channel === val;
    return (
      <button
        key={val}
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => setChannel(val)}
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
    <div className="min-h-screen bg-gray-900 text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Group Messaging</h1>
          <p className="text-gray-400 mt-2">{event.name}</p>
        </div>

        {(!emailEnabled || !smsEnabled) && (
          <div className="flex items-start gap-3 bg-yellow-900/30 border border-yellow-700 rounded-lg p-4 text-yellow-200 text-sm">
            <AlertTriangle className="h-5 w-5 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              {!emailEnabled && (
                <p>
                  Email is off. Set <code>RESEND_API_KEY</code> to enable it.
                </p>
              )}
              {!smsEnabled && (
                <p>
                  SMS is off. Set <code>TWILIO_ACCOUNT_SID</code>,{' '}
                  <code>TWILIO_AUTH_TOKEN</code>, and{' '}
                  <code>TWILIO_PHONE_NUMBER</code> (or{' '}
                  <code>TWILIO_MESSAGING_SERVICE_SID</code>) to enable it.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Audience */}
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
                {chBtn('EMAIL', 'Email', Mail)}
                {chBtn('SMS', 'Text', MessageSquare)}
                {chBtn('BOTH', 'Email + Text', Send)}
              </div>
              {wantsSms && (
                <p className="text-xs text-gray-400">
                  SMS is limited to operational event updates covered by the
                  attendee opt-in. Promotional texting requires the granular
                  preferences tracked in the compliance backlog.
                </p>
              )}
              {communityPostAvailable && (
                <label className="mt-3 flex items-start gap-3 rounded-lg border border-gray-700 bg-gray-900/60 px-3 py-3 text-sm text-gray-200">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-gray-600 bg-gray-900 text-blue-600 focus:ring-blue-500"
                    checked={postToCommunity}
                    onChange={(e) => setPostToCommunity(e.target.checked)}
                  />
                  <span>
                    <span className="font-medium text-white">
                      Also post to community
                    </span>
                    <span className="mt-0.5 block text-xs text-gray-400">
                      One composer feeds email/SMS and Beehiiv Community
                      (save_community_post) when the community integration is
                      enabled. Env-gated no-op if the API key is unset.
                    </span>
                  </span>
                </label>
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
                      No saved segments for this event yet. Create one from the
                      segments manager, or use By class / Individuals.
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
                        onChange={(e) => setSavedSegmentId(e.target.value)}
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
                          Recipient count is computed from the segment&apos;s
                          compiled filter (messageable statuses only).
                        </p>
                      )}
                    </>
                  )}
                </div>
              ) : mode === 'segment' ? (
                <div className="space-y-5">
                  <div>
                    <p
                      id="broadcast-groups-label"
                      className="text-sm text-gray-400 mb-2"
                    >
                      Recipient groups
                    </p>
                    <div
                      role="group"
                      aria-labelledby="broadcast-groups-label"
                      className="flex flex-wrap gap-2"
                    >
                      {AUDIENCE_GROUP_KINDS.map((kind) => {
                        const pressed = groups.includes(kind);
                        const count = groupCounts[kind];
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
                              ({count})
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs text-gray-500 mt-2">
                      Sponsors and volunteers are email-only (no SMS consent on
                      those contacts). Overlapping emails are deduped once.
                    </p>
                  </div>

                  {includeAttendees && (
                  <div>
                    <p id="broadcast-classes-label" className="text-sm text-gray-400 mb-2">
                      Classes (ticket types) — none selected = everyone
                    </p>
                    <div
                      role="group"
                      aria-label="Select ticket classes by role"
                      className="mb-3 flex flex-wrap gap-2"
                    >
                      {TICKET_ROLE_KINDS.filter((role) => role !== 'ATTENDEE').map(
                        (role) => {
                          const idsForRole = ticketTypes
                            .filter(
                              (t) =>
                                normalizeTicketRoleKind(t.roleKind) === role ||
                                (role === 'VENDOR' && t.isVendor)
                            )
                            .map((t) => t.id);
                          if (idsForRole.length === 0) return null;
                          const allSelected = idsForRole.every((id) =>
                            ticketTypeIds.includes(id)
                          );
                          return (
                            <button
                              key={role}
                              type="button"
                              aria-pressed={allSelected}
                              onClick={() => {
                                if (allSelected) {
                                  setTicketTypeIds((prev) =>
                                    prev.filter((id) => !idsForRole.includes(id))
                                  );
                                } else {
                                  setTicketTypeIds((prev) =>
                                    [...new Set([...prev, ...idsForRole])]
                                  );
                                }
                              }}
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
                      {ticketTypes.map((t) => {
                        const role = normalizeTicketRoleKind(
                          t.roleKind ?? (t.isVendor ? 'VENDOR' : 'ATTENDEE')
                        );
                        const roleLabel =
                          ticketRoleBadgeLabel(role) ??
                          (t.isVendor ? TICKET_ROLE_LABELS.VENDOR : null);
                        return (
                          <label
                            key={t.id}
                            className="flex items-center gap-3 text-sm cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={ticketTypeIds.includes(t.id)}
                              onChange={() =>
                                toggle(ticketTypeIds, setTicketTypeIds, t.id)
                              }
                              className="rounded"
                            />
                            <span className="flex-1">{t.name}</span>
                            {roleLabel ? (
                              <span className="text-xs bg-purple-900 text-purple-200 px-2 py-0.5 rounded">
                                {roleLabel}
                              </span>
                            ) : null}
                            {t.isVirtual && (
                              <span className="text-xs bg-gray-700 text-gray-300 px-2 py-0.5 rounded">
                                Virtual
                              </span>
                            )}
                            <span className="text-gray-500">
                              {t.activeCount ?? 0}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  )}

                  {includeAttendees && (
                  <div>
                    <p id="broadcast-status-label" className="text-sm text-gray-400 mb-2">
                      Status — none selected = all active
                    </p>
                    <div
                      role="group"
                      aria-labelledby="broadcast-status-label"
                      className="flex flex-wrap gap-2"
                    >
                      {STATUS_OPTIONS.map((s) => {
                        const pressed = statuses.includes(s.value);
                        return (
                          <button
                            key={s.value}
                            type="button"
                            aria-pressed={pressed}
                            onClick={() => toggle(statuses, setStatuses, s.value)}
                            className={`px-3 py-1 rounded text-xs font-medium border ${
                              pressed
                                ? 'bg-blue-600 border-blue-500'
                                : 'bg-gray-900 border-gray-700 text-gray-300'
                            }`}
                          >
                            {s.label}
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
                      ).map(([val, label]) => {
                        const selected = checkedIn === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setCheckedIn(val)}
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
                      <p
                        id="broadcast-sponsor-tiers-label"
                        className="text-sm text-gray-400 mb-2"
                      >
                        Sponsor tiers — none selected = all sponsors
                      </p>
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
                                onChange={() =>
                                  toggle(
                                    sponsorTierIds,
                                    setSponsorTierIds,
                                    tier.id
                                  )
                                }
                                className="rounded"
                              />
                              <span className="flex-1">{tier.name}</span>
                              <span className="text-gray-500">
                                {tier.contactCount}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {includeVolunteers && (
                    <div>
                      <p
                        id="broadcast-volunteer-status-label"
                        className="text-sm text-gray-400 mb-2"
                      >
                        Volunteer status — none selected = active
                      </p>
                      <div
                        role="group"
                        aria-labelledby="broadcast-volunteer-status-label"
                        className="flex flex-wrap gap-2"
                      >
                        {VOLUNTEER_STATUS_OPTIONS.map((s) => {
                          const pressed = volunteerStatuses.includes(s.value);
                          return (
                            <button
                              key={s.value}
                              type="button"
                              aria-pressed={pressed}
                              onClick={() => {
                                setVolunteerStatuses((prev) =>
                                  prev.includes(s.value)
                                    ? prev.filter((x) => x !== s.value)
                                    : [...prev, s.value]
                                );
                              }}
                              className={`px-3 py-1 rounded text-xs font-medium border ${
                                pressed
                                  ? 'bg-blue-600 border-blue-500'
                                  : 'bg-gray-900 border-gray-700 text-gray-300'
                              }`}
                            >
                              {s.label}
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
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search name or email..."
                      className="w-full bg-gray-900 border border-gray-700 rounded-lg pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div
                    role="group"
                    aria-label="Individual recipients"
                    className="max-h-72 overflow-y-auto divide-y divide-gray-700 border border-gray-700 rounded-lg"
                  >
                    {pickerRows.map((a) => (
                      <label
                        key={a.id}
                        className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-700/50"
                      >
                        <input
                          type="checkbox"
                          checked={individualIds.has(a.id)}
                          onChange={() => toggleIndividual(a)}
                          className="rounded"
                        />
                        <span className="flex-1">
                          <span className="block">{a.name}</span>
                          <span className="block text-xs text-gray-500">{a.email}</span>
                        </span>
                        {a.smsEligible && (
                          <MessageSquare
                            className="h-3.5 w-3.5 text-green-400"
                            aria-hidden="true"
                          />
                        )}
                        {a.checkedIn && (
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
                      onClick={() =>
                        void loadPickerPage({
                          cursor: pickerCursor,
                          append: true,
                        })
                      }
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
                    Over the synchronous send cap of {MAX_BROADCAST_RECIPIENTS}.
                    Narrow this audience before sending.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Compose */}
          <div className="space-y-6">
            <div className="bg-gray-800 rounded-lg p-6 space-y-4">
              <h2 className="text-lg font-semibold">Compose</h2>
              {wantsEmail && (
                <div>
                  <label
                    htmlFor="broadcast-subject"
                    className="block text-sm text-gray-300 mb-1"
                  >
                    Email subject
                  </label>
                  <input
                    id="broadcast-subject"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    placeholder="A quick update about the event"
                  />
                </div>
              )}
              {wantsEmail && (
                <div>
                  <label
                    htmlFor="broadcast-body"
                    className="block text-sm text-gray-300 mb-1"
                  >
                    Message (email body)
                  </label>
                  <RichTextEditor
                    value={emailBodyHtml}
                    onChange={(html, text) => {
                      setEmailBodyHtml(html);
                      setEmailBodyText(text);
                    }}
                    disabled={sending || sendingTest}
                  />
                </div>
              )}
              {wantsSms && (
                <div>
                  <label
                    htmlFor="broadcast-sms-body"
                    className="block text-sm text-gray-300 mb-1"
                  >
                    {wantsEmail ? (
                      <>
                        SMS text{' '}
                        <span className="text-gray-500">
                          (optional — defaults to the email text, {smsBody.length}{' '}
                          chars)
                        </span>
                      </>
                    ) : (
                      <>Message ({smsBody.length} chars)</>
                    )}
                  </label>
                  <textarea
                    id="broadcast-sms-body"
                    value={smsBody}
                    onChange={(e) => setSmsBody(e.target.value)}
                    rows={wantsEmail ? 3 : 8}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    placeholder={
                      wantsEmail
                        ? 'Short version for text. Keep it under ~320 characters.'
                        : 'Write the plain-text message.'
                    }
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    The event name and Reply STOP instructions are added automatically.
                  </p>
                </div>
              )}
              {wantsEmail && (
                <button
                  type="button"
                  onClick={handleSendTest}
                  disabled={sending || sendingTest || !emailEnabled}
                  className="w-full rounded-lg border border-blue-500 px-4 py-2.5 text-sm font-medium text-blue-200 transition hover:bg-blue-950 disabled:cursor-not-allowed disabled:border-gray-600 disabled:text-gray-500"
                >
                  {sendingTest ? 'Sending test...' : 'Send test to myself'}
                </button>
              )}
              <button
                type="button"
                onClick={handleSend}
                disabled={sending || sendingTest || !channelEnabled}
                className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 rounded-lg px-4 py-3 font-medium transition"
              >
                <Send className="h-4 w-4" />
                {sending ? 'Sending...' : `Send to ${recipientCount}`}
              </button>
            </div>
          </div>
        </div>

        {/* History */}
        <div className="bg-gray-800 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-700">
            <h2 className="text-lg font-semibold">Recent broadcasts</h2>
          </div>
          {broadcasts.length === 0 ? (
            <p className="px-6 py-8 text-center text-gray-500 text-sm">
              No broadcasts yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-700 text-gray-400">
                    <th className="text-left py-3 px-4 font-medium">When</th>
                    <th className="text-left py-3 px-4 font-medium">Channel</th>
                    <th className="text-left py-3 px-4 font-medium">Audience</th>
                    <th className="text-left py-3 px-4 font-medium">Subject</th>
                    <th className="text-right py-3 px-4 font-medium">Email</th>
                    <th className="text-right py-3 px-4 font-medium">SMS</th>
                    <th className="text-right py-3 px-4 font-medium">
                      Failed deliveries
                    </th>
                    <th className="text-left py-3 px-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {broadcasts.map((b) => (
                    <tr key={b.id} className="border-b border-gray-700/60">
                      <td className="py-3 px-4 text-gray-400 whitespace-nowrap">
                        <time
                          dateTime={b.sentAt ?? b.createdAt}
                          suppressHydrationWarning
                        >
                          {new Date(b.sentAt ?? b.createdAt).toLocaleString()}
                        </time>
                      </td>
                      <td className="py-3 px-4">{b.channel}</td>
                      <td className="py-3 px-4 text-gray-300 max-w-xs truncate">
                        {b.audienceLabel}
                      </td>
                      <td className="py-3 px-4 text-gray-300 max-w-xs truncate">
                        {b.subject ?? '—'}
                      </td>
                      <td className="py-3 px-4 text-right">{b.emailSent}</td>
                      <td className="py-3 px-4 text-right">{b.smsSent}</td>
                      <td className="py-3 px-4 text-right">
                        {b.failedCount > 0 ? (
                          <span className="text-red-400">{b.failedCount}</span>
                        ) : (
                          0
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`text-xs px-2 py-1 rounded ${
                            b.status === 'SENT'
                              ? 'bg-green-900 text-green-200'
                              : b.status === 'PARTIAL'
                                ? 'bg-yellow-900 text-yellow-200'
                                : b.status === 'FAILED'
                                  ? 'bg-red-900 text-red-200'
                                  : 'bg-gray-700 text-gray-300'
                          }`}
                        >
                          {b.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
