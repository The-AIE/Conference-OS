'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { toast } from 'sonner';
import {
  AUDIENCE_GROUP_KINDS,
  MAX_BROADCAST_RECIPIENTS,
  type AudienceGroupKind,
  type AudienceMode,
  type BroadcastChannel,
  type CheckedInFilter,
  type MessageableVolunteerStatus,
} from '@/lib/broadcasts';
import {
  previewBroadcastAudience,
  searchMessagingAttendees,
  sendBroadcast,
  sendTestBroadcast,
  type BroadcastAttendeeRow,
} from './actions';
import type { MessagingClientProps } from './messaging-client-types';

type MessagingClientControllerInput = Pick<
  MessagingClientProps,
  | 'event'
  | 'ticketTypes'
  | 'sponsorTiers'
  | 'savedSegments'
  | 'emailEnabled'
  | 'smsEnabled'
>;

export function hasMeaningfulMessageText(value: string): boolean {
  return value.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '').length > 0;
}

export function useMessagingClient({
  event,
  ticketTypes,
  sponsorTiers,
  savedSegments,
  emailEnabled,
  smsEnabled,
}: MessagingClientControllerInput) {
  const [channel, setChannel] = useState<BroadcastChannel>(() =>
    emailEnabled ? 'EMAIL' : smsEnabled ? 'SMS' : 'EMAIL'
  );
  const [mode, setMode] = useState<AudienceMode>('segment');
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
  const [savedSegmentId, setSavedSegmentId] = useState(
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

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      250
    );
    return () => window.clearTimeout(timer);
  }, [search]);

  // One page of picker rows. Fetching is kept apart from applying the result
  // so the effect below only sets state once the request settles.
  const fetchPickerPage = useCallback(
    (cursor: string | null) =>
      searchMessagingAttendees({
        eventId: event.id,
        slug: event.slug,
        search: debouncedSearch,
        cursor,
        pageSize: 50,
      }),
    [debouncedSearch, event.id, event.slug]
  );

  // Applies a settled page request unless a newer one has started since.
  const settlePickerPage = useCallback(
    (
      seq: number,
      outcome:
        | { ok: true; result: Awaited<ReturnType<typeof searchMessagingAttendees>> }
        | { ok: false },
      append: boolean
    ) => {
      if (seq !== searchSeq.current) return;
      setPickerLoading(false);
      if (!outcome.ok) {
        toast.error('Could not load attendees');
        return;
      }
      const { result } = outcome;
      if (!result.success) {
        toast.error(result.error || 'Could not load attendees');
        return;
      }
      setPickerRows((previous) => (append ? [...previous, ...result.rows] : result.rows));
      setPickerCursor(result.nextCursor);
      setPickerHasMore(result.hasMore);
    },
    []
  );

  const loadPickerPage = useCallback(
    (cursor: string | null, append: boolean) => {
      const seq = ++searchSeq.current;
      return fetchPickerPage(cursor).then(
        (result) => settlePickerPage(seq, { ok: true, result }, append),
        () => settlePickerPage(seq, { ok: false }, append)
      );
    },
    [fetchPickerPage, settlePickerPage]
  );

  // A new search (or switching to the picker) starts from an empty list. The
  // reset runs during render when the query changes; the effect only fetches.
  const pickerQuery = mode === 'individual' ? `${event.id}\u0000${debouncedSearch}` : null;
  const [pickerRowsFor, setPickerRowsFor] = useState(pickerQuery);
  if (pickerRowsFor !== pickerQuery) {
    setPickerRowsFor(pickerQuery);
    if (pickerQuery !== null) {
      setPickerRows([]);
      setPickerCursor(null);
      setPickerHasMore(false);
      setPickerLoading(true);
    }
  }

  useEffect(() => {
    if (mode !== 'individual') return;
    void loadPickerPage(null, false);
  }, [mode, loadPickerPage]);

  const includeAttendees = groups.includes('attendees');
  const includeSponsors = groups.includes('sponsors');
  const includeVolunteers = groups.includes('volunteers');

  // The segment the preview counts are for. Its identity changes only when a
  // filter does, so "counts loading" is simply "the counts are not for this
  // segment yet", with no synchronous setState in the effect.
  const segmentAudience = useMemo(
    () =>
      mode === 'segment'
        ? {
            mode: 'segment' as const,
            groups,
            ticketTypeIds: includeAttendees ? ticketTypeIds : [],
            statuses: includeAttendees ? statuses : [],
            checkedIn: includeAttendees ? checkedIn : ('all' as const),
            individualIds: [],
            savedSegmentId: null,
            sponsorTierIds: includeSponsors ? sponsorTierIds : [],
            volunteerStatuses: includeVolunteers ? volunteerStatuses : [],
          }
        : null,
    [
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
    ]
  );
  const [countsSettledFor, setCountsSettledFor] = useState<typeof segmentAudience>(null);
  const countsLoading = segmentAudience !== null && countsSettledFor !== segmentAudience;

  useEffect(() => {
    if (!segmentAudience) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void previewBroadcastAudience({
        eventId: event.id,
        slug: event.slug,
        audience: segmentAudience,
      })
        .then((result) => {
          if (cancelled) return;
          if (result.success) {
            setSegmentTotal(result.total);
            setSegmentSmsEligible(result.smsEligible);
          }
        })
        .finally(() => {
          if (!cancelled) setCountsSettledFor(segmentAudience);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [segmentAudience, event.id, event.slug]);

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
        ? Array.from(selectedIndividuals.values()).filter(
            (attendee) => attendee.smsEligible
          ).length
        : segmentSmsEligible;
  const overRecipientCap = recipientCount > MAX_BROADCAST_RECIPIENTS;

  const toggleGroup = (kind: AudienceGroupKind) => {
    setGroups((previous) => {
      if (previous.includes(kind)) {
        if (previous.length === 1) return previous;
        return previous.filter((group) => group !== kind);
      }
      return AUDIENCE_GROUP_KINDS.filter(
        (group) => group === kind || previous.includes(group)
      ) as AudienceGroupKind[];
    });
  };

  const toggleListValue = (
    setValue: Dispatch<SetStateAction<string[]>>,
    id: string
  ) => {
    setValue((previous) =>
      previous.includes(id)
        ? previous.filter((value) => value !== id)
        : [...previous, id]
    );
  };

  const toggleTicketRole = (idsForRole: string[]) => {
    setTicketTypeIds((previous) => {
      const allSelected = idsForRole.every((id) => previous.includes(id));
      return allSelected
        ? previous.filter((id) => !idsForRole.includes(id))
        : [...new Set([...previous, ...idsForRole])];
    });
  };

  const toggleIndividual = (row: BroadcastAttendeeRow) => {
    setIndividualIds((previous) => {
      const next = new Set(previous);
      if (next.has(row.id)) next.delete(row.id);
      else next.add(row.id);
      return next;
    });
    setSelectedIndividuals((previous) => {
      const next = new Map(previous);
      if (next.has(row.id)) next.delete(row.id);
      else next.set(row.id, row);
      return next;
    });
  };

  const toggleVolunteerStatus = (status: MessageableVolunteerStatus) => {
    setVolunteerStatuses((previous) =>
      previous.includes(status)
        ? previous.filter((value) => value !== status)
        : [...previous, status]
    );
  };

  const setEmailBody = (html: string, text: string) => {
    setEmailBodyHtml(html);
    setEmailBodyText(text);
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
          .filter((ticketType) => ticketTypeIds.includes(ticketType.id))
          .map((ticketType) => ticketType.name);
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
            .filter((tier) => sponsorTierIds.includes(tier.id))
            .map((tier) => tier.name)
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
      const result = await sendBroadcast({
        requestId,
        eventId: event.id,
        slug: event.slug,
        channel,
        subject: subject.trim() || undefined,
        body: wantsEmail ? emailBodyHtml : smsBody,
        bodyFormat: wantsEmail ? 'html' : 'plain',
        smsBody:
          wantsEmail && wantsSms ? smsBody.trim() || undefined : undefined,
        audience: {
          mode,
          groups: mode === 'segment' ? groups : undefined,
          ticketTypeIds:
            mode === 'segment' && includeAttendees
              ? ticketTypeIds
              : undefined,
          statuses:
            mode === 'segment' && includeAttendees ? statuses : undefined,
          checkedIn:
            mode === 'segment' && includeAttendees ? checkedIn : undefined,
          individualIds:
            mode === 'individual' ? Array.from(individualIds) : undefined,
          savedSegmentId:
            mode === 'saved_segment' ? savedSegmentId : undefined,
          sponsorTierIds:
            mode === 'segment' && includeSponsors
              ? sponsorTierIds
              : undefined,
          volunteerStatuses:
            mode === 'segment' && includeVolunteers
              ? volunteerStatuses
              : undefined,
        },
      });
      if (result.success) {
        requestIdRef.current = null;
        toast.success(
          result.queued
            ? `Queued — sending to ${result.recipientCount ?? 0} recipient(s)`
            : `Sent — ${result.emailSent ?? 0} email, ${result.smsSent ?? 0} SMS` +
                (result.failed ? `, ${result.failed} failed` : '')
        );
        if (result.smsSkippedUnconfigured) {
          toast.error('SMS was requested but Twilio is not configured.');
        }
        setSubject('');
        setEmailBodyHtml('');
        setEmailBodyText('');
        setSmsBody('');
      } else {
        // Ambiguous enqueue / in-flight P2002: keep the requestId so a retry
        // hits the unique constraint instead of creating a second Broadcast.
        // Validation errors never reached create — mint a fresh id next time.
        if (!result.reuseRequestId) {
          requestIdRef.current = null;
        }
        toast.error(result.error || 'Send failed');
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

  return {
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
    subject,
    setSubject,
    emailBodyHtml,
    smsBody,
    setSmsBody,
    sending,
    sendingTest,
    wantsSms,
    wantsEmail,
    channelEnabled,
    selectedSavedSegment,
    includeAttendees,
    includeSponsors,
    includeVolunteers,
    recipientCount,
    smsEligible,
    overRecipientCap,
    toggleGroup,
    toggleTicketRole,
    toggleTicketType: (id: string) => toggleListValue(setTicketTypeIds, id),
    toggleStatus: (status: string) => toggleListValue(setStatuses, status),
    toggleIndividual,
    toggleSponsorTier: (id: string) => toggleListValue(setSponsorTierIds, id),
    toggleVolunteerStatus,
    setEmailBody,
    loadMorePicker: () => {
      setPickerLoading(true);
      return loadPickerPage(pickerCursor, true);
    },
    handleSend,
    handleSendTest,
  };
}

export type MessagingClientController = ReturnType<typeof useMessagingClient>;
