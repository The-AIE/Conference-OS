'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { Event, EventFormat, EventStatus, EventType } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import {
  validateEventDetailsUrlFields,
  type EventDetailsFieldErrors,
  type EventDetailsUrlField,
} from '@/lib/event-details-form';
import { EVENT_TYPE_OPTIONS } from '@/lib/event-type';
import { isServerActionBodySizeError } from '@/lib/url-field-guard';
import {
  updateEventDetails,
  type ScheduleOnDateChange,
} from '../actions';
import {
  seededBadgeLabel,
  type SeededEventRow,
} from '@/lib/seed-provenance';
import { toast } from 'sonner';
import { EventImageUploadButton } from './event-image-upload';
// Reused destructive-action confirmation pattern (#322 / #1193): ConfirmDialog
// is the only structured confirm dialog in this codebase (schedule-builder,
// attendee-organizations, task-collab-panel). Import across the settings/
// schedule boundary is reuse, not a new pattern.
import ConfirmDialog from '../../schedule/components/confirm-dialog';

export type LegalGoLiveWarning = {
  ready: boolean;
  summary: string;
};

interface EventDetailsSectionProps {
  event: Event;
  /**
   * #1131: warn (do not block) when Status is Published but required legal
   * documents are still the template or contain `[PLACEHOLDER]` tokens.
   */
  legalGoLive?: LegalGoLiveWarning;
  /**
   * #1425: seeded Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem
   * rows for this event. Same query as the publish gate.
   */
  seededRows?: SeededEventRow[];
}

const statusOptions: { value: EventStatus; label: string }[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'COMING_SOON', label: 'Coming Soon' },
  { value: 'PUBLISHED', label: 'Published' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'COMPLETED', label: 'Completed' },
];

const formatOptions: { value: EventFormat; label: string }[] = [
  { value: 'IN_PERSON', label: 'In Person' },
  { value: 'VIRTUAL', label: 'Virtual' },
  { value: 'HYBRID', label: 'Hybrid' },
];

// Common city zones used by US/CA events; free-text still accepted via datalist.
const TIMEZONE_SUGGESTIONS = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'America/Toronto',
  'America/Vancouver',
  'UTC',
];

export default function EventDetailsSection({
  event,
  legalGoLive,
  seededRows = [],
}: EventDetailsSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<EventDetailsFieldErrors>({});
  const [scheduleConfirm, setScheduleConfirm] = useState<{
    sessionCount: number;
  } | null>(null);
  const [seededPublishConfirm, setSeededPublishConfirm] = useState<{
    seededRows: SeededEventRow[];
    scheduleOnDateChange?: ScheduleOnDateChange;
  } | null>(null);
  const [formData, setFormData] = useState({
    name: event.name,
    slug: event.slug,
    description: event.description || '',
    startDate: event.startDate.toISOString().split('T')[0],
    endDate: event.endDate.toISOString().split('T')[0],
    status: event.status,
    eventFormat: event.eventFormat,
    eventType: event.eventType,
    timezone: event.timezone || 'America/New_York',
    bannerUrl: event.bannerUrl || '',
    websiteUrl: event.websiteUrl || '',
    xHandle: event.xHandle || '',
    linkedinUrl: event.linkedinUrl || '',
    hashtag: event.hashtag || '',
    /** #726: event-wide default for session seat reservations. */
    sessionSignupsEnabled: event.sessionSignupsEnabled === true,
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target;
    const checked =
      type === 'checkbox' ? (e.target as HTMLInputElement).checked : undefined;
    setFormData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
    if (
      name === 'bannerUrl' ||
      name === 'websiteUrl' ||
      name === 'linkedinUrl'
    ) {
      const key = name as EventDetailsUrlField;
      if (fieldErrors[key]) {
        setFieldErrors((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
  };

  const buildPayload = () => ({
    name: formData.name,
    slug: formData.slug,
    description: formData.description || null,
    startDate: new Date(formData.startDate),
    endDate: new Date(formData.endDate),
    status: formData.status as EventStatus,
    eventFormat: formData.eventFormat as EventFormat,
    eventType: formData.eventType as EventType,
    timezone: formData.timezone,
    bannerUrl: formData.bannerUrl || null,
    websiteUrl: formData.websiteUrl || null,
    xHandle: formData.xHandle || null,
    linkedinUrl: formData.linkedinUrl || null,
    hashtag: formData.hashtag || null,
    sessionSignupsEnabled: formData.sessionSignupsEnabled,
  });

  /**
   * Client-side first (#1209): a multi-MB data: URI in Banner URL exceeds
   * Next's default 1MB server-action body limit, so updateEventDetails never
   * runs and the organizer only saw a generic failure. Reject here with the
   * shared pure URL-field guard before any network write.
   */
  const validateUrlFieldsClientSide = (): boolean => {
    const errors = validateEventDetailsUrlFields({
      bannerUrl: formData.bannerUrl,
      websiteUrl: formData.websiteUrl,
      linkedinUrl: formData.linkedinUrl,
    });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      const first = errors.bannerUrl ?? errors.websiteUrl ?? errors.linkedinUrl;
      toast.error(first ?? 'Some URL fields need attention.');
      return false;
    }
    return true;
  };

  const commitDetails = async (
    scheduleOnDateChange?: ScheduleOnDateChange,
    publishWithSeededRows?: boolean
  ) => {
    if (!validateUrlFieldsClientSide()) {
      return;
    }
    setIsLoading(true);
    try {
      const options =
        scheduleOnDateChange || publishWithSeededRows === true
          ? {
              ...(scheduleOnDateChange ? { scheduleOnDateChange } : {}),
              ...(publishWithSeededRows === true
                ? { publishWithSeededRows: true as const }
                : {}),
            }
          : undefined;
      const result = await updateEventDetails(
        event.id,
        buildPayload(),
        options
      );

      if (result.status === 'needs_schedule_confirmation') {
        setScheduleConfirm({ sessionCount: result.sessionCount });
        return;
      }
      if (result.status === 'needs_seeded_confirmation') {
        setSeededPublishConfirm({
          seededRows: result.seededRows,
          scheduleOnDateChange,
        });
        return;
      }

      setScheduleConfirm(null);
      setSeededPublishConfirm(null);
      toast.success(
        scheduleOnDateChange === 'clear'
          ? 'Event dates updated and schedule cleared'
          : 'Event details updated successfully'
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      // Shared matcher: only genuine body-size signals — not stale-deployment
      // "Failed to find Server Action" (#1209).
      if (isServerActionBodySizeError(message)) {
        toast.error(
          'One of the URL fields is too large to save. Use an https:// URL, not an inlined image.'
        );
      } else {
        // A seeded-rows block is never reached here — it's a return value
        // (see above), not a thrown error, precisely so this generic path
        // (which in production only ever sees a redacted, non-specific
        // Server Action error message) never has to distinguish it.
        toast.error(message || 'Failed to update event details');
      }
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "event-details",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await commitDetails();
  };

  const sessionCount = scheduleConfirm?.sessionCount ?? 0;
  const sessionWord = sessionCount === 1 ? 'session' : 'sessions';

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">
        Event Details
        {seededBadgeLabel(event.seedBatch) ? (
          <span className="ml-3 align-middle rounded-full bg-amber-900/60 px-2 py-0.5 text-xs font-medium text-amber-300">
            Seeded
          </span>
        ) : null}
      </h2>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label
            htmlFor="event-settings-name"
            className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
          >
            Event Name
            <FieldHelp fieldKey="event-settings.name" label="Event Name" />
          </label>
          <input
            id="event-settings-name"
            type="text"
            name="name"
            value={formData.name}
            onChange={handleChange}
            required
            aria-describedby={fieldHelpDescribedById('event-settings.name')}
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="event-settings-slug"
            className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
          >
            Slug
            <FieldHelp fieldKey="event-settings.slug" label="Slug" />
          </label>
          <input
            id="event-settings-slug"
            type="text"
            name="slug"
            value={formData.slug}
            onChange={handleChange}
            required
            aria-describedby={fieldHelpDescribedById('event-settings.slug')}
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="event-settings-description"
            className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
          >
            Description
            <FieldHelp
              fieldKey="event-settings.description"
              label="Description"
            />
          </label>
          <textarea
            id="event-settings-description"
            name="description"
            value={formData.description}
            onChange={handleChange}
            rows={4}
            aria-describedby={fieldHelpDescribedById('event-settings.description')}
            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="event-settings-start-date"
              className="mb-2 block text-sm font-medium text-gray-300"
            >
              Start Date
            </label>
            <input
              id="event-settings-start-date"
              type="date"
              name="startDate"
              value={formData.startDate}
              onChange={handleChange}
              required
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            />
          </div>
          <div>
            <label
              htmlFor="event-settings-end-date"
              className="mb-2 block text-sm font-medium text-gray-300"
            >
              End Date
            </label>
            <input
              id="event-settings-end-date"
              type="date"
              name="endDate"
              value={formData.endDate}
              onChange={handleChange}
              required
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="event-settings-status"
              className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
            >
              Status
              <FieldHelp fieldKey="event-settings.status" label="Status" />
            </label>
            <select
              id="event-settings-status"
              name="status"
              value={formData.status}
              onChange={handleChange}
              aria-describedby={[
                fieldHelpDescribedById('event-settings.status'),
                legalGoLive &&
                !legalGoLive.ready &&
                formData.status === 'PUBLISHED'
                  ? 'event-settings-legal-warning'
                  : null,
              ]
                .filter(Boolean)
                .join(' ')}
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
            >
              {statusOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {legalGoLive &&
            !legalGoLive.ready &&
            formData.status === 'PUBLISHED' ? (
              <p
                id="event-settings-legal-warning"
                role="status"
                className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
              >
                {legalGoLive.summary}{' '}
                <a
                  href="/organizer/legal"
                  className="font-medium text-amber-50 underline underline-offset-2 hover:text-white"
                >
                  Edit legal documents
                </a>
                . Publishing is still allowed.
              </p>
            ) : null}
            {seededRows.length > 0 ? (
              <p
                id="event-settings-seeded-warning"
                role="status"
                className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
              >
                {seededRows.length} seeded{' '}
                {seededRows.length === 1 ? 'row' : 'rows'} on this event
                {formData.status === 'PUBLISHED'
                  ? ' — publishing requires an explicit override.'
                  : ' (marked Seeded in organizer views). Publishing will require an explicit override.'}{' '}
                {seededRows
                  .slice(0, 8)
                  .map((row) => `${row.model} "${row.label}"`)
                  .join('; ')}
                {seededRows.length > 8
                  ? `; and ${seededRows.length - 8} more`
                  : ''}
                .
              </p>
            ) : null}
          </div>
          <div>
            <label
              htmlFor="event-settings-format"
              className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
            >
              Event format
              <FieldHelp
                fieldKey="event-settings.eventFormat"
                label="Event format"
              />
            </label>
            <select
              id="event-settings-format"
              name="eventFormat"
              value={formData.eventFormat}
              onChange={handleChange}
              aria-describedby={fieldHelpDescribedById('event-settings.eventFormat')}
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
            >
              {formatOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="event-settings-type"
            className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
          >
            Event type
            <FieldHelp
              fieldKey="event-settings.eventType"
              label="Event type"
            />
          </label>
          <select
            id="event-settings-type"
            name="eventType"
            value={formData.eventType}
            onChange={handleChange}
            aria-describedby={fieldHelpDescribedById('event-settings.eventType')}
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
          >
            {EVENT_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="event-settings-timezone"
            className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
          >
            Timezone
            <FieldHelp
              fieldKey="event-settings.timezone"
              label="Timezone"
            />
          </label>
          <input
            id="event-settings-timezone"
            type="text"
            name="timezone"
            list="event-timezone-suggestions"
            value={formData.timezone}
            onChange={handleChange}
            required
            placeholder="America/New_York"
            aria-describedby={fieldHelpDescribedById('event-settings.timezone')}
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
          />
          <datalist id="event-timezone-suggestions">
            {TIMEZONE_SUGGESTIONS.map((tz) => (
              <option key={tz} value={tz} />
            ))}
          </datalist>
        </div>

        <div>
          <label
            htmlFor="event-settings-banner-url"
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Banner URL
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <input
              id="event-settings-banner-url"
              type="text"
              name="bannerUrl"
              value={formData.bannerUrl}
              onChange={handleChange}
              placeholder="https://example.com/banner.jpg"
              aria-invalid={fieldErrors.bannerUrl ? true : undefined}
              aria-describedby={
                [
                  'event-settings-banner-url-help',
                  fieldErrors.bannerUrl
                    ? 'event-settings-banner-url-error'
                    : null,
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              className="min-w-0 flex-1 rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            />
            <EventImageUploadButton
              eventId={event.id}
              kind="banner"
              disabled={isLoading}
              onUploaded={(url) => {
                setFormData((prev) => ({ ...prev, bannerUrl: url }));
                if (fieldErrors.bannerUrl) {
                  setFieldErrors((prev) => {
                    const next = { ...prev };
                    delete next.bannerUrl;
                    return next;
                  });
                }
              }}
            />
          </div>
          <p id="event-settings-banner-url-help" className="mt-1 text-xs text-gray-500">
            Upload a PNG, JPG, or WebP (max 8MB), or paste an https:// image URL.
            Do not paste an inlined image (data:…); host the file and use its URL.
          </p>
          {fieldErrors.bannerUrl && (
            <p
              id="event-settings-banner-url-error"
              role="alert"
              className="mt-1 text-sm text-red-400"
            >
              {fieldErrors.bannerUrl}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="event-settings-website-url"
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Website URL
          </label>
          <input
            id="event-settings-website-url"
            type="text"
            name="websiteUrl"
            value={formData.websiteUrl}
            onChange={handleChange}
            placeholder="https://example.com"
            aria-invalid={fieldErrors.websiteUrl ? true : undefined}
            aria-describedby={
              fieldErrors.websiteUrl
                ? 'event-settings-website-url-error'
                : undefined
            }
            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          />
          {fieldErrors.websiteUrl && (
            <p
              id="event-settings-website-url-error"
              role="alert"
              className="mt-1 text-sm text-red-400"
            >
              {fieldErrors.websiteUrl}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="event-settings-x-handle"
              className="mb-2 block text-sm font-medium text-gray-300"
            >
              X Handle
            </label>
            <input
              id="event-settings-x-handle"
              type="text"
              name="xHandle"
              value={formData.xHandle}
              onChange={handleChange}
              placeholder="@handle"
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            />
          </div>
          <div>
            <label
              htmlFor="event-settings-linkedin-url"
              className="mb-2 block text-sm font-medium text-gray-300"
            >
              LinkedIn URL
            </label>
            <input
              id="event-settings-linkedin-url"
              type="text"
              name="linkedinUrl"
              value={formData.linkedinUrl}
              onChange={handleChange}
              placeholder="https://linkedin.com/company/..."
              aria-invalid={fieldErrors.linkedinUrl ? true : undefined}
              aria-describedby={
                fieldErrors.linkedinUrl
                  ? 'event-settings-linkedin-url-error'
                  : undefined
              }
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            />
            {fieldErrors.linkedinUrl && (
              <p
                id="event-settings-linkedin-url-error"
                role="alert"
                className="mt-1 text-sm text-red-400"
              >
                {fieldErrors.linkedinUrl}
              </p>
            )}
          </div>
        </div>

        <div>
          <label
            htmlFor="event-settings-hashtag"
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Hashtag
          </label>
          <input
            id="event-settings-hashtag"
            type="text"
            name="hashtag"
            value={formData.hashtag}
            onChange={handleChange}
            placeholder="#eventname"
            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          />
        </div>

        <div className="rounded-lg border border-gray-700 bg-gray-800/50 p-4">
          <div className="flex items-start gap-3">
            <input
              type="checkbox"
              id="event-settings-session-signups-enabled"
              name="sessionSignupsEnabled"
              checked={formData.sessionSignupsEnabled}
              onChange={handleChange}
              className="mt-1 rounded border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500"
            />
            <label
              htmlFor="event-settings-session-signups-enabled"
              className="cursor-pointer"
            >
              <span className="block text-sm font-medium text-gray-200">
                Enable session sign-ups (event default)
              </span>
              <span className="mt-0.5 block text-xs text-gray-400">
                When on, capacity-limited sessions show reserve/waitlist on the
                public session page. Individual sessions can force this on or
                off in the schedule editor. Default is off.
              </span>
            </label>
          </div>
        </div>

        <div className="flex gap-3 pt-4">
          <button
            type="submit"
            disabled={isLoading}
            aria-busy={isLoading}
            className="flex-1 rounded-lg bg-blue-600 px-6 py-2 font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
          >
            {isLoading ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </form>

      {/* #1193: only shown when the server reports dates are changing AND
          sessions already exist. Keep is the safe default; clear is the
          secondary destructive path. Cancel aborts with no write. */}
      <ConfirmDialog
        open={scheduleConfirm !== null}
        title="Event dates are changing"
        description={`This event has ${sessionCount} scheduled ${sessionWord}. Changing the dates may leave them scheduled outside the new event window. Keep the existing schedule as-is (you can adjust session times later), or clear the schedule so it can be rebuilt for the new dates.`}
        isDangerous={false}
        confirmLabel="Keep schedule"
        secondaryLabel="Clear schedule"
        secondaryIsDangerous
        onConfirm={() => {
          void commitDetails('keep');
        }}
        onSecondary={() => {
          void commitDetails('clear');
        }}
        onCancel={() => setScheduleConfirm(null)}
      />

      <ConfirmDialog
        open={seededPublishConfirm !== null}
        title="This event contains seeded rows"
        description={
          seededPublishConfirm
            ? `${seededPublishConfirm.seededRows.length} seeded ${
                seededPublishConfirm.seededRows.length === 1 ? 'row' : 'rows'
              }: ${seededPublishConfirm.seededRows
                .slice(0, 8)
                .map((row) => `${row.model} "${row.label}"`)
                .join('; ')}${
                seededPublishConfirm.seededRows.length > 8
                  ? `; and ${seededPublishConfirm.seededRows.length - 8} more`
                  : ''
              }.`
            : 'Publishing is blocked until you review the seeded rows or explicitly override.'
        }
        isDangerous
        confirmLabel="Publish with seeded rows"
        cancelLabel="Cancel"
        onConfirm={() => {
          const scheduleOnDateChange =
            seededPublishConfirm?.scheduleOnDateChange;
          setSeededPublishConfirm(null);
          void commitDetails(scheduleOnDateChange, true);
        }}
        onCancel={() => setSeededPublishConfirm(null)}
      />
    </div>
  );
}
