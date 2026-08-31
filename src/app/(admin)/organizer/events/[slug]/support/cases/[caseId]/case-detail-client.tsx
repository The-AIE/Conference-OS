'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, useTransition } from 'react';
import {
  addSupportCaseNoteAction,
  addSupportCaseParticipantAction,
  heartbeatSupportCasePresenceAction,
  moveSupportCaseQueueAction,
  transferSupportCaseEventAction,
  removeSupportCaseParticipantAction,
  replyToSupportCaseAction,
  setSupportCaseTagsAction,
  snoozeSupportCaseAction,
  updateSupportCaseAssigneeAction,
  updateSupportCasePriorityAction,
  updateSupportCaseStatusAction,
} from '../../actions';
import { SNOOZE_PRESETS_HOURS } from '@/lib/support/queue-query';
import { renderNoteMarkdownLite } from '@/lib/support/case-notifications-core';
import {
  PRESENCE_HEARTBEAT_MS,
  formatPresenceBanner,
} from '@/lib/support/presence';
import {
  SUPPORT_CASE_STATUS_LABELS,
  nextSupportCaseStatuses,
  type SupportCaseStatusValue,
} from '@/lib/support/status';

export type CaseMessageView = {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  fromEmail: string;
  toEmails: string[];
  subject: string | null;
  bodyText: string | null;
  bodyHtmlSanitized: string | null;
  createdAt: string;
  messageId: string;
};

export type MemberOption = {
  userId: string;
  email: string;
  role: string;
};

export type QueueOption = {
  id: string;
  name: string;
};

export type TransferEventOption = {
  id: string;
  slug: string;
  name: string;
  sponsorsQueueName: string;
};

export type CaseNoteView = {
  id: string;
  authorClerkId: string;
  bodyMarkdown: string;
  mentionedClerkIds: string[];
  createdAt: string;
};

export type CaseParticipantView = {
  id: string;
  email: string;
  name: string | null;
  source: string;
};

const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;

export default function CaseDetailClient({
  slug,
  caseId,
  status,
  priority,
  assigneeClerkId,
  queueId,
  messages,
  notes,
  participants,
  members,
  queues,
  transferEvents = [],
  canTransfer = false,
  currentClerkId,
  tags: initialTags,
  snoozedUntil: initialSnoozedUntil,
}: {
  slug: string;
  caseId: string;
  status: SupportCaseStatusValue;
  priority: string;
  assigneeClerkId: string | null;
  queueId: string;
  messages: CaseMessageView[];
  notes: CaseNoteView[];
  participants: CaseParticipantView[];
  members: MemberOption[];
  queues: QueueOption[];
  transferEvents?: TransferEventOption[];
  canTransfer?: boolean;
  currentClerkId: string | null;
  tags: string[];
  snoozedUntil: string | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [tags, setTags] = useState(initialTags);
  const [isReplying, setIsReplying] = useState(false);
  const [viewers, setViewers] = useState<
    Array<{ clerkId: string; isReplying: boolean; label: string }>
  >([]);
  const [replyAll, setReplyAll] = useState(true);
  const [newParticipant, setNewParticipant] = useState('');
  const [transferEventId, setTransferEventId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [isPending, startTransition] = useTransition();

  const lastMessageId = useMemo(
    () => messages[messages.length - 1]?.id ?? null,
    [messages],
  );

  const memberLabel = (clerkId: string) =>
    members.find((m) => m.userId === clerkId)?.email ?? clerkId;

  // #894 presence heartbeat
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const res = await heartbeatSupportCasePresenceAction(
        slug,
        caseId,
        isReplying,
      );
      if (cancelled || !res.success) return;
      setViewers(
        res.viewers
          .filter((v) => v.clerkId !== currentClerkId)
          .map((v) => ({
            clerkId: v.clerkId,
            isReplying: v.isReplying,
            label: v.label,
          })),
      );
    };
    void tick();
    const id = window.setInterval(() => void tick(), PRESENCE_HEARTBEAT_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [slug, caseId, isReplying, currentClerkId]);

  const presenceBanner = formatPresenceBanner(viewers);

  const run = (
    fn: () => Promise<{ success: boolean; error?: string; message?: string; code?: string }>,
    opts?: { clearReply?: boolean },
  ) => {
    setError(null);
    setInfo(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
        // Stale send: refresh thread but keep draft
        if (result.code === 'stale_send') {
          router.refresh();
        }
      } else {
        if (result.message) setInfo(result.message);
        if (opts?.clearReply !== false) setReply('');
        setNoteBody('');
        router.refresh();
      }
    });
  };

  const saveTags = (next: string[]) => {
    setTags(next);
    run(() => setSupportCaseTagsAction(slug, caseId, next));
  };

  const nextStatuses = nextSupportCaseStatuses(status);

  return (
    <div className="space-y-6">
      {presenceBanner ? (
        <div
          className="rounded-md border border-sky-800/60 bg-sky-950/40 px-3 py-2 text-sm text-sky-100"
          role="status"
        >
          {presenceBanner}
        </div>
      ) : null}

      <section
        aria-labelledby="tags-snooze-heading"
        className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      >
        <h2 id="tags-snooze-heading" className="text-lg font-semibold">
          Tags &amp; snooze
        </h2>
        <div className="mt-2 flex flex-wrap gap-1">
          {tags.length === 0 ? (
            <span className="text-sm text-gray-500">No tags</span>
          ) : (
            tags.map((t) => (
              <button
                key={t}
                type="button"
                disabled={isPending}
                onClick={() => saveTags(tags.filter((x) => x !== t))}
                className="rounded bg-indigo-900/60 px-2 py-0.5 text-xs text-indigo-100 hover:bg-red-900/40"
                title="Remove tag"
              >
                {t} ×
              </button>
            ))
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            placeholder="Add tag"
            className="rounded-md border border-gray-600 bg-gray-950 px-2 py-1 text-sm text-white"
          />
          <button
            type="button"
            disabled={isPending || !tagInput.trim()}
            onClick={() => {
              const t = tagInput.trim().toLowerCase();
              if (!t || tags.includes(t)) return;
              setTagInput('');
              saveTags([...tags, t]);
            }}
            className="rounded-md border border-gray-600 px-2 py-1 text-sm text-gray-200"
          >
            Add tag
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-gray-400">
            Snooze:{' '}
            {initialSnoozedUntil
              ? `until ${new Date(initialSnoozedUntil).toLocaleString()}`
              : 'not snoozed'}
          </span>
          {SNOOZE_PRESETS_HOURS.map((p) => (
            <button
              key={p.label}
              type="button"
              disabled={isPending}
              onClick={() => {
                const until = new Date(
                  Date.now() + p.hours * 60 * 60 * 1000,
                ).toISOString();
                run(() => snoozeSupportCaseAction(slug, caseId, until));
              }}
              className="rounded border border-gray-700 px-2 py-0.5 text-xs text-gray-300 hover:border-violet-500"
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            disabled={isPending || !initialSnoozedUntil}
            onClick={() =>
              run(() => snoozeSupportCaseAction(slug, caseId, null))
            }
            className="rounded border border-gray-700 px-2 py-0.5 text-xs text-gray-300 hover:border-gray-500"
          >
            Clear
          </button>
        </div>
      </section>
      {error ? (
        <div
          className="rounded-md border border-red-700 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          role="alert"
        >
          {error}
        </div>
      ) : null}
      {info ? (
        <div
          className="rounded-md border border-emerald-700 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-100"
          role="status"
        >
          {info}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3 rounded-lg border border-gray-700 bg-gray-950/40 p-4">
        <label className="flex flex-col text-xs text-gray-400">
          Status
          <select
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            value={status}
            disabled={isPending}
            onChange={(e) =>
              run(() =>
                updateSupportCaseStatusAction(slug, caseId, e.target.value)
              )
            }
            aria-label="Case status"
          >
            <option value={status}>
              {SUPPORT_CASE_STATUS_LABELS[status]}
            </option>
            {nextStatuses.map((s) => (
              <option key={s} value={s}>
                {SUPPORT_CASE_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs text-gray-400">
          Assignee
          <select
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            value={assigneeClerkId ?? ''}
            disabled={isPending}
            onChange={(e) =>
              run(() =>
                updateSupportCaseAssigneeAction(
                  slug,
                  caseId,
                  e.target.value || null
                )
              )
            }
            aria-label="Case assignee"
          >
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.email} ({m.role})
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs text-gray-400">
          Priority
          <select
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            value={priority}
            disabled={isPending}
            onChange={(e) =>
              run(() =>
                updateSupportCasePriorityAction(slug, caseId, e.target.value)
              )
            }
            aria-label="Case priority"
          >
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs text-gray-400">
          Queue
          <select
            className="mt-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
            value={queueId}
            disabled={isPending}
            onChange={(e) =>
              run(() => moveSupportCaseQueueAction(slug, caseId, e.target.value))
            }
            aria-label="Move case to queue"
          >
            {queues.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name}
              </option>
            ))}
          </select>
        </label>

        {canTransfer && transferEvents.length > 0 ? (
          <div className="flex flex-col text-xs text-gray-400 sm:col-span-2">
            <span>Move to event</span>
            <div className="mt-1 flex flex-wrap items-end gap-2">
              <select
                className="rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                value={transferEventId}
                disabled={isPending}
                onChange={(e) => setTransferEventId(e.target.value)}
                aria-label="Destination event"
              >
                <option value="">Select event…</option>
                {transferEvents.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </select>
              <select
                className="rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                value={transferEventId ? 'sponsors' : ''}
                disabled
                aria-label="Destination Sponsors queue"
              >
                <option value="">
                  {transferEventId
                    ? (transferEvents.find((e) => e.id === transferEventId)
                        ?.sponsorsQueueName ?? 'Sponsors')
                    : 'Sponsors queue'}
                </option>
                <option value="sponsors">
                  {transferEvents.find((e) => e.id === transferEventId)
                    ?.sponsorsQueueName ?? 'Sponsors'}
                </option>
              </select>
              <input
                type="text"
                className="min-w-[12rem] flex-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                placeholder="Reason (optional)"
                value={transferReason}
                disabled={isPending}
                onChange={(e) => setTransferReason(e.target.value)}
                aria-label="Transfer reason"
              />
              <button
                type="button"
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                disabled={isPending || !transferEventId}
                onClick={() =>
                  run(async () => {
                    const res = await transferSupportCaseEventAction(
                      slug,
                      caseId,
                      transferEventId,
                      transferReason,
                    );
                    if (res.success && res.message) {
                      setInfo(res.message);
                      const dest = transferEvents.find(
                        (e) => e.id === transferEventId,
                      );
                      if (dest) {
                        router.push(
                          `/organizer/events/${dest.slug}/support/cases/${caseId}`,
                        );
                      }
                    }
                    return res;
                  })
                }
              >
                Move
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <section aria-labelledby="thread-heading">
        <h2 id="thread-heading" className="mb-3 text-lg font-semibold">
          Thread
        </h2>
        <ol className="space-y-4">
          {messages.map((m) => {
            const inbound = m.direction === 'INBOUND';
            return (
              <li
                key={m.id}
                className={
                  inbound
                    ? 'rounded-lg border border-gray-700 bg-gray-950/50 p-4'
                    : 'rounded-lg border border-blue-900/50 bg-blue-950/20 p-4'
                }
              >
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-xs text-gray-400">
                  <span>
                    <span
                      className={
                        inbound
                          ? 'font-medium text-amber-200'
                          : 'font-medium text-blue-200'
                      }
                    >
                      {inbound ? 'Inbound' : 'Outbound'}
                    </span>
                    {' · '}
                    {m.fromEmail}
                    {m.toEmails.length > 0
                      ? ` → ${m.toEmails.join(', ')}`
                      : ''}
                  </span>
                  <time dateTime={m.createdAt}>
                    {new Date(m.createdAt).toLocaleString()}
                  </time>
                </div>
                {m.subject ? (
                  <p className="mb-2 text-sm font-medium text-gray-200">
                    {m.subject}
                  </p>
                ) : null}
                {/* bodyHtmlSanitized is sanitized at inbound/outbound boundary */}
                {m.bodyHtmlSanitized ? (
                  <div
                    className="prose prose-invert prose-sm max-w-none text-gray-200"
                    dangerouslySetInnerHTML={{ __html: m.bodyHtmlSanitized }}
                  />
                ) : (
                  <pre className="whitespace-pre-wrap font-sans text-sm text-gray-200">
                    {m.bodyText || '(empty)'}
                  </pre>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section
        aria-labelledby="notes-heading"
        className="rounded-lg border border-amber-800/60 bg-amber-950/25 p-4"
      >
        <h2 id="notes-heading" className="text-lg font-semibold text-amber-100">
          Internal notes
        </h2>
        <p className="mt-1 text-sm text-amber-200/70">
          Private to organizers. Never included in outbound email replies.
          Mention teammates with <code className="text-amber-100">@email</code>{' '}
          or <code className="text-amber-100">@user_…</code>.
        </p>
        <ol className="mt-3 space-y-3">
          {notes.length === 0 ? (
            <li className="text-sm text-amber-200/50">No notes yet.</li>
          ) : (
            notes.map((n) => (
              <li
                key={n.id}
                className="rounded-md border border-amber-900/40 bg-amber-950/40 p-3"
              >
                <div className="mb-1 flex flex-wrap justify-between gap-2 text-xs text-amber-200/70">
                  <span>{memberLabel(n.authorClerkId)}</span>
                  <time dateTime={n.createdAt}>
                    {new Date(n.createdAt).toLocaleString()}
                  </time>
                </div>
                <div
                  className="prose prose-invert prose-sm max-w-none text-amber-50"
                  dangerouslySetInnerHTML={{
                    __html: renderNoteMarkdownLite(n.bodyMarkdown),
                  }}
                />
              </li>
            ))
          )}
        </ol>
        <label
          className="mt-3 block text-sm text-amber-100"
          htmlFor="note-body"
        >
          Add note
        </label>
        <textarea
          id="note-body"
          value={noteBody}
          onChange={(e) => setNoteBody(e.target.value)}
          rows={3}
          disabled={isPending}
          className="mt-1 w-full rounded-md border border-amber-800/50 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-600"
          placeholder="Note for the team… @colleague@example.com"
        />
        {/* datalist is wired via a helper input — React's TextareaHTMLAttributes omits list */}
        <input
          type="text"
          list="support-note-mention-list"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          readOnly
        />
        <datalist id="support-note-mention-list">
          {members.map((m) => (
            <option key={m.userId} value={`@${m.email}`}>
              {m.email}
            </option>
          ))}
        </datalist>
        <button
          type="button"
          disabled={isPending || !noteBody.trim()}
          onClick={() =>
            run(() => addSupportCaseNoteAction(slug, caseId, noteBody))
          }
          className="mt-2 rounded-md bg-amber-700 px-4 py-2 text-sm font-medium text-white hover:bg-amber-600 disabled:opacity-50"
        >
          {isPending ? 'Saving…' : 'Post note'}
        </button>
      </section>

      <section
        aria-labelledby="participants-heading"
        className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      >
        <h2 id="participants-heading" className="text-lg font-semibold">
          Participants
        </h2>
        <p className="mt-1 text-sm text-gray-400">
          Humans on the thread (To/CC). Automation and queue addresses are never
          added. Reply-all keeps them on Cc.
        </p>
        <ul className="mt-3 space-y-2 text-sm">
          {participants.length === 0 ? (
            <li className="text-gray-500">No participants captured yet.</li>
          ) : (
            participants.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-gray-800 px-2 py-1.5"
              >
                <span>
                  <span className="text-gray-200">
                    {p.name ? `${p.name} <${p.email}>` : p.email}
                  </span>
                  <span className="ml-2 text-xs uppercase text-gray-500">
                    {p.source}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(() =>
                      removeSupportCaseParticipantAction(slug, caseId, p.id),
                    )
                  }
                  className="text-xs text-red-300 hover:text-red-200"
                >
                  Remove
                </button>
              </li>
            ))
          )}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            type="email"
            value={newParticipant}
            onChange={(e) => setNewParticipant(e.target.value)}
            placeholder="colleague@example.com"
            className="min-w-[12rem] flex-1 rounded-md border border-gray-600 bg-gray-950 px-3 py-1.5 text-sm text-white"
          />
          <button
            type="button"
            disabled={isPending || !newParticipant.trim()}
            onClick={() =>
              run(async () => {
                const res = await addSupportCaseParticipantAction(
                  slug,
                  caseId,
                  newParticipant,
                );
                if (res.success) setNewParticipant('');
                return res;
              })
            }
            className="rounded-md border border-gray-600 px-3 py-1.5 text-sm text-gray-200 hover:border-blue-500 disabled:opacity-50"
          >
            Add
          </button>
        </div>
      </section>

      <section
        aria-labelledby="reply-heading"
        className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      >
        <h2 id="reply-heading" className="text-lg font-semibold">
          Reply
        </h2>
        <p className="mt-1 text-sm text-gray-400">
          Sends via Resend with In-Reply-To / References and a{' '}
          <code className="text-gray-300">[CASE-nnn]</code> subject token so
          the sender&apos;s mail client keeps the thread.
        </p>
        <label className="mt-3 block text-sm text-gray-300" htmlFor="reply-body">
          Message
        </label>
        <textarea
          id="reply-body"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onFocus={() => setIsReplying(true)}
          onBlur={() => setIsReplying(false)}
          rows={6}
          disabled={isPending}
          className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-600"
          placeholder="Type your reply…"
        />
        <label className="mt-2 inline-flex items-center gap-2 text-sm text-gray-300">
          <input
            type="checkbox"
            checked={replyAll}
            onChange={(e) => setReplyAll(e.target.checked)}
          />
          Reply all (Cc other participants)
        </label>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={isPending || !reply.trim()}
            onClick={() =>
              run(
                () =>
                  replyToSupportCaseAction(slug, caseId, reply, {
                    expectedLastMessageId: lastMessageId,
                    replyAll,
                  }),
                { clearReply: true },
              )
            }
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {isPending ? 'Sending…' : 'Send reply'}
          </button>
          <span className="text-xs text-gray-500">
            First outbound reply stamps first-response time (SLA clock).
          </span>
        </div>
      </section>
    </div>
  );
}
