'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { OrganizationLegalDocument } from '@prisma/client';
import {
  LEGAL_DOC_META,
  type LegalDocTypeValue,
  type LegalDocumentFieldErrors,
} from '@/lib/legal-documents';
import { saveLegalDocument } from './actions';

export interface LegalDocListItem {
  docType: LegalDocTypeValue;
  path: string;
  defaultTitle: string;
  shortLabel: string;
  document: {
    id: string;
    title: string;
    body: string;
    isPublished: boolean;
    effectiveDate: string | null;
    updatedAt: string;
  } | null;
}

interface Props {
  items: LegalDocListItem[];
}

function toForm(item: LegalDocListItem) {
  return {
    title: item.document?.title ?? item.defaultTitle,
    body: item.document?.body ?? '',
    effectiveDate: item.document?.effectiveDate ?? '',
    isPublished: item.document?.isPublished ?? true,
  };
}

export default function LegalDocumentsClient({ items }: Props) {
  const [selected, setSelected] = useState<LegalDocTypeValue>(items[0]?.docType ?? 'TERMS');
  const current = useMemo(
    () => items.find((i) => i.docType === selected) ?? items[0],
    [items, selected]
  );

  const [form, setForm] = useState(() => toForm(current));
  const [fieldErrors, setFieldErrors] = useState<LegalDocumentFieldErrors>({});
  const [saving, setSaving] = useState(false);

  function selectType(docType: LegalDocTypeValue) {
    const next = items.find((i) => i.docType === docType);
    if (!next) return;
    setSelected(docType);
    setForm(toForm(next));
    setFieldErrors({});
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!current) return;
    setSaving(true);
    setFieldErrors({});
    try {
      const result = await saveLegalDocument({
        docType: current.docType,
        title: form.title,
        body: form.body,
        effectiveDate: form.effectiveDate.trim() === '' ? null : form.effectiveDate.trim(),
        isPublished: form.isPublished,
      });
      if (!result.ok) {
        if (result.errors) setFieldErrors(result.errors);
        toast.error(result.message ?? 'Could not save this document.');
        return;
      }
      toast.success(`${LEGAL_DOC_META[current.docType].shortLabel} saved.`);
    } catch {
      toast.error('Could not save this document.');
    } finally {
      setSaving(false);
    }
  }

  if (!current) {
    return (
      <p className="text-sm text-gray-400">No legal document types are configured.</p>
    );
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[240px_minmax(0,1fr)]">
      <nav aria-label="Legal documents" className="space-y-1">
        {items.map((item) => {
          const active = item.docType === selected;
          const status = item.document
            ? item.document.isPublished
              ? 'Published'
              : 'Draft'
            : 'Template';
          return (
            <button
              key={item.docType}
              type="button"
              onClick={() => selectType(item.docType)}
              className={[
                'flex w-full flex-col rounded-lg border px-3 py-2.5 text-left transition-colors',
                active
                  ? 'border-blue-500/60 bg-blue-950/40 text-white'
                  : 'border-gray-700 bg-gray-800/60 text-gray-200 hover:border-gray-500',
              ].join(' ')}
            >
              <span className="text-sm font-medium">{item.shortLabel}</span>
              <span className="mt-0.5 text-xs text-gray-400">
                {status} · {item.path}
              </span>
            </button>
          );
        })}
      </nav>

      <form onSubmit={onSave} className="space-y-5 rounded-lg border border-gray-700 bg-gray-800/40 p-5">
        <div>
          <h2 className="text-lg font-semibold text-white">{current.shortLabel}</h2>
          <p className="mt-1 text-sm text-gray-400">
            Public URL:{' '}
            <a
              href={current.path}
              className="text-blue-400 hover:underline"
              target="_blank"
              rel="noreferrer"
            >
              {current.path}
            </a>
            . Leave body empty and the public page keeps the in-repo template.
            When published with body text, the template notice is hidden.
          </p>
        </div>

        <div>
          <label htmlFor="legal-title" className="block text-sm font-medium text-gray-200">
            Title
          </label>
          <input
            id="legal-title"
            type="text"
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            maxLength={200}
            required
          />
          {fieldErrors.title ? (
            <p className="mt-1 text-sm text-red-400" role="alert">
              {fieldErrors.title}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor="legal-effective" className="block text-sm font-medium text-gray-200">
            Effective date
          </label>
          <input
            id="legal-effective"
            type="date"
            value={form.effectiveDate}
            onChange={(e) => setForm((f) => ({ ...f, effectiveDate: e.target.value }))}
            className="mt-1 w-full max-w-xs rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
          />
          {fieldErrors.effectiveDate ? (
            <p className="mt-1 text-sm text-red-400" role="alert">
              {fieldErrors.effectiveDate}
            </p>
          ) : (
            <p className="mt-1 text-xs text-gray-500">
              Shown as &quot;Last updated&quot; on the public page. Optional.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            id="legal-published"
            type="checkbox"
            checked={form.isPublished}
            onChange={(e) => setForm((f) => ({ ...f, isPublished: e.target.checked }))}
            className="h-4 w-4 rounded border-gray-600 bg-gray-900"
          />
          <label htmlFor="legal-published" className="text-sm text-gray-200">
            Published (uncheck to keep a draft while the public page uses the template)
          </label>
        </div>

        <div>
          <label htmlFor="legal-body" className="block text-sm font-medium text-gray-200">
            Body (Markdown)
          </label>
          <textarea
            id="legal-body"
            value={form.body}
            onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
            rows={22}
            className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 font-mono text-sm text-white"
            placeholder={'## 1. Agreement\n\nYour counsel-reviewed text goes here…'}
            required
          />
          {fieldErrors.body ? (
            <p className="mt-1 text-sm text-red-400" role="alert">
              {fieldErrors.body}
            </p>
          ) : (
            <p className="mt-1 text-xs text-gray-500">
              Supports headings (## / ###), lists, links, bold, italic, and inline code.
              HTML is escaped and sanitized on render. Use{' '}
              <code className="rounded bg-gray-800 px-1">{'{{REFUND_DEADLINE}}'}</code>{' '}
              for the ticket refund/transfer deadline (one month before the
              featured event&apos;s start date in that event&apos;s timezone).
              Publishing fails if that token cannot resolve or any other{' '}
              <code className="rounded bg-gray-800 px-1">{'{{TOKEN}}'}</code>{' '}
              remains unsubstituted.
            </p>
          )}
        </div>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save document'}
          </button>
          {current.document ? (
            <span className="text-xs text-gray-500">
              Last saved {new Date(current.document.updatedAt).toLocaleString()}
            </span>
          ) : null}
        </div>
      </form>
    </div>
  );
}

/** Serialize a Prisma row for the client (dates → ISO strings). */
export function serializeLegalDocument(
  doc: OrganizationLegalDocument | null
): LegalDocListItem['document'] {
  if (!doc) return null;
  return {
    id: doc.id,
    title: doc.title,
    body: doc.body,
    isPublished: doc.isPublished,
    effectiveDate: doc.effectiveDate
      ? doc.effectiveDate.toISOString().slice(0, 10)
      : null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}
