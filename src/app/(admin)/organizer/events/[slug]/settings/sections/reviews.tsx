'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { Event, EventTestimonial, ReviewStatus } from '@prisma/client';
import { toast } from 'sonner';
import { Rating } from '@/components/rating';
import {
  REVIEW_ICON_KEYS,
  REVIEW_ICON_LABELS,
  resolveReviewIconKey,
  type ReviewIconKey,
} from '@/lib/review-icons';
import {
  createEventTestimonial,
  deleteTestimonial,
  setTestimonialStatus,
  updateEventReviewIcon,
  updateEventTestimonial,
} from '@/app/(admin)/organizer/reviews/actions';

type Props = {
  event: Event;
  testimonials: EventTestimonial[];
};

const EMPTY_FORM = {
  authorName: '',
  authorRole: '',
  authorTitle: '',
  avatarUrl: '',
  quote: '',
  rating: '5',
  mediaUrl: '',
  mediaType: '' as '' | 'video' | 'image',
  isHighlighted: true,
  status: 'APPROVED' as ReviewStatus,
  source: 'import',
};

export default function ReviewsSection({ event, testimonials }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reviewIcon, setReviewIcon] = useState<ReviewIconKey>(
    resolveReviewIconKey(event.reviewIcon)
  );
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const list = testimonials;

  const saveIcon = () => {
    startTransition(async () => {
      try {
        await updateEventReviewIcon(event.id, reviewIcon);
        toast.success('Review icon saved');
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to save icon');
      }
    });
  };

  const startEdit = (t: EventTestimonial) => {
    setEditingId(t.id);
    setForm({
      authorName: t.authorName,
      authorRole: t.authorRole ?? '',
      authorTitle: t.authorTitle ?? '',
      avatarUrl: t.avatarUrl ?? '',
      quote: t.quote,
      rating: t.rating != null ? String(t.rating) : '',
      mediaUrl: t.mediaUrl ?? '',
      mediaType: (t.mediaType as '' | 'video' | 'image') || '',
      isHighlighted: t.isHighlighted,
      status: t.status,
      source: t.source ?? 'import',
    });
  };

  const resetForm = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
  };

  const saveTestimonial = () => {
    startTransition(async () => {
      try {
        const payload = {
          authorName: form.authorName,
          authorRole: form.authorRole || null,
          authorTitle: form.authorTitle || null,
          avatarUrl: form.avatarUrl || null,
          quote: form.quote,
          rating: form.rating ? Number(form.rating) : null,
          mediaUrl: form.mediaUrl || null,
          mediaType: form.mediaType || null,
          isHighlighted: form.isHighlighted,
          status: form.status,
          source: form.source || null,
        };
        if (editingId) {
          await updateEventTestimonial(editingId, payload);
          toast.success('Testimonial updated');
        } else {
          await createEventTestimonial(event.id, payload);
          toast.success('Testimonial added');
        }
        resetForm();
        router.refresh();
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Failed to save testimonial'
        );
      }
    });
  };

  const moderate = (
    id: string,
    action: 'approve' | 'reject' | 'delete'
  ) => {
    startTransition(async () => {
      try {
        if (action === 'delete') {
          if (!window.confirm('Delete this testimonial?')) return;
          await deleteTestimonial(id);
          toast.success('Deleted');
        } else {
          const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
          await setTestimonialStatus(id, status);
          toast.success(action === 'approve' ? 'Approved' : 'Rejected');
        }
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Action failed');
      }
    });
  };

  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h2 className="mb-2 text-xl font-bold text-white">Reviews</h2>
        <p className="text-sm text-gray-400">
          Choose how ratings appear on the public event page, and manage
          testimonials for this event.
        </p>
      </div>

      <div className="rounded-lg border border-gray-700 bg-gray-800 p-6">
        <h3 className="mb-4 text-sm font-semibold text-gray-200">
          Rating icon
        </h3>
        <p className="mb-4 text-xs text-gray-400">
          Used when rendering 1–5 ratings on public social-proof cards.
        </p>
        <div className="mb-4 flex flex-wrap gap-3">
          {REVIEW_ICON_KEYS.map((key) => (
            <label
              key={key}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                reviewIcon === key
                  ? 'border-blue-500 bg-blue-950/40 text-white'
                  : 'border-gray-600 text-gray-300 hover:border-gray-500'
              }`}
            >
              <input
                type="radio"
                name="reviewIcon"
                value={key}
                checked={reviewIcon === key}
                onChange={() => setReviewIcon(key)}
                className="sr-only"
              />
              <Rating value={5} icon={key} sizeClassName="h-3.5 w-3.5" />
              <span>{REVIEW_ICON_LABELS[key]}</span>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-4">
          <button
            type="button"
            disabled={pending}
            onClick={saveIcon}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            Save icon
          </button>
          <div className="flex items-center gap-2 text-xs text-gray-400">
            Preview:
            <Rating value={4} icon={reviewIcon} />
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-gray-700 bg-gray-800 p-6">
        <h3 className="mb-4 text-sm font-semibold text-gray-200">
          {editingId ? 'Edit testimonial' : 'Add testimonial'}
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Author name *"
            value={form.authorName}
            onChange={(v) => setForm((f) => ({ ...f, authorName: v }))}
          />
          <Field
            label="Role (Attendee / Speaker / …)"
            value={form.authorRole}
            onChange={(v) => setForm((f) => ({ ...f, authorRole: v }))}
          />
          <Field
            label="Title / company"
            value={form.authorTitle}
            onChange={(v) => setForm((f) => ({ ...f, authorTitle: v }))}
          />
          <Field
            label="Avatar URL"
            value={form.avatarUrl}
            onChange={(v) => setForm((f) => ({ ...f, avatarUrl: v }))}
          />
          <label className="flex flex-col gap-1 text-xs text-gray-400 sm:col-span-2">
            Quote *
            <textarea
              value={form.quote}
              onChange={(e) =>
                setForm((f) => ({ ...f, quote: e.target.value }))
              }
              rows={3}
              className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Rating (1–5)
            <select
              value={form.rating}
              onChange={(e) =>
                setForm((f) => ({ ...f, rating: e.target.value }))
              }
              className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            >
              <option value="">None</option>
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={String(n)}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Status
            <select
              value={form.status}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  status: e.target.value as ReviewStatus,
                }))
              }
              className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            >
              <option value="APPROVED">APPROVED</option>
              <option value="PENDING">PENDING</option>
              <option value="REJECTED">REJECTED</option>
            </select>
          </label>
          <Field
            label="Media URL"
            value={form.mediaUrl}
            onChange={(v) => setForm((f) => ({ ...f, mediaUrl: v }))}
          />
          <label className="flex flex-col gap-1 text-xs text-gray-400">
            Media type
            <select
              value={form.mediaType}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  mediaType: e.target.value as '' | 'video' | 'image',
                }))
              }
              className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            >
              <option value="">None</option>
              <option value="video">video</option>
              <option value="image">image</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-300 sm:col-span-2">
            <input
              type="checkbox"
              checked={form.isHighlighted}
              onChange={(e) =>
                setForm((f) => ({ ...f, isHighlighted: e.target.checked }))
              }
              className="rounded border-gray-600 bg-gray-700"
            />
            Highlight on home / cross-event social proof
          </label>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={saveTestimonial}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {editingId ? 'Update' : 'Add'} testimonial
          </button>
          {editingId ? (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-md border border-gray-600 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700"
            >
              Cancel edit
            </button>
          ) : null}
        </div>
      </div>

      <div className="rounded-lg border border-gray-700 bg-gray-800 p-6">
        <h3 className="mb-4 text-sm font-semibold text-gray-200">
          Testimonials ({list.length})
        </h3>
        {list.length === 0 ? (
          <p className="text-sm text-gray-500">No testimonials yet.</p>
        ) : (
          <ul className="space-y-3">
            {list.map((t) => (
              <li
                key={t.id}
                className="rounded-lg border border-gray-700 bg-gray-900/50 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">
                        {t.authorName}
                      </span>
                      {t.authorRole ? (
                        <span className="text-xs text-gray-500">
                          {t.authorRole}
                        </span>
                      ) : null}
                      <span className="rounded-full bg-gray-700 px-2 py-0.5 text-[10px] uppercase tracking-wide text-gray-300">
                        {t.status}
                      </span>
                      {t.isHighlighted ? (
                        <span className="text-[10px] text-rocket-400">
                          Highlighted
                        </span>
                      ) : null}
                    </div>
                    {t.rating != null ? (
                      <div className="mt-1">
                        <Rating value={t.rating} icon={reviewIcon} />
                      </div>
                    ) : null}
                    <p className="mt-2 text-sm text-gray-300 line-clamp-3">
                      {t.quote}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => startEdit(t)}
                      className="rounded border border-gray-600 px-2 py-1 text-xs text-gray-200 hover:bg-gray-800"
                    >
                      Edit
                    </button>
                    {t.status !== 'APPROVED' ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => moderate(t.id, 'approve')}
                        className="rounded border border-emerald-700/50 px-2 py-1 text-xs text-emerald-300 hover:bg-emerald-950/30"
                      >
                        Approve
                      </button>
                    ) : null}
                    {t.status !== 'REJECTED' ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => moderate(t.id, 'reject')}
                        className="rounded border border-yellow-700/50 px-2 py-1 text-xs text-yellow-200 hover:bg-yellow-950/20"
                      >
                        Reject
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => moderate(t.id, 'delete')}
                      className="rounded border border-red-700/50 px-2 py-1 text-xs text-red-300 hover:bg-red-950/30"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-gray-400">
      {label}
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
      />
    </label>
  );
}
