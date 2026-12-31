'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import { partnerPageContent, previewPartnerPageContent } from '@/lib/partner-page-content';

type Content = ReturnType<typeof partnerPageContent.parse>;
type Target = { eventId: string; eventSponsorId: string; pageId: string | null };
type Snapshot = Target & {
  revision: number; publishedRevision: number | null;
  status: 'DRAFT' | 'PUBLISHED' | 'WITHDRAWN'; draft: Content;
};
type Command = Target & { revision: number } & ({ kind: 'save'; draft: Content } | { kind: 'publish' });
type Props = {
  initial: Omit<Snapshot, 'draft'> & { draft: unknown };
  writeAction: (input: Command) => Promise<
    { success: true; revision: number; pageId: string } | { success: false; error: string }
  >;
};
const field = 'block w-full min-w-0 rounded-md border p-2 text-base font-normal';
const button = 'rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-50';
const blank = { label: '', url: '' };

// Remount on navigation to a different partner, never on a same-page refresh.
// The server must authorize reads and derive the writer from the session.
export function PartnerPageEditor(props: Props) {
  const { eventId, eventSponsorId, pageId } = props.initial;
  const { draft, revision, status, publishedRevision } = props.initial;
  // A missing page uses revision zero. An existing untouched row uses one. Never erase
  // partial content by turning a failed parse into an editable blank page.
  const newPage = revision === 0 && pageId === null;
  const empty = (newPage || (revision === 1 && !!pageId)) && status === 'DRAFT' && publishedRevision === null &&
    draft !== null && typeof draft === 'object' && !Array.isArray(draft) && Object.keys(draft).length === 0;
  const parsed = partnerPageContent.safeParse(draft);
  if ((newPage && !empty) || (!newPage && (!pageId || revision < 1)) || (!empty && !parsed.success)) return <p role="alert">Cannot load this draft. Contact an event organizer.</p>;
  const content = parsed.success ? parsed.data : {
    name: '', description: null, logoUrl: null, website: null, socialLinks: [], callToAction: null,
  };
  return <EditorSession key={JSON.stringify([eventId, eventSponsorId])}
    initial={{ ...props.initial, draft: content }} writeAction={props.writeAction} />;
}

type EditorProps = { initial: Snapshot; writeAction: Props['writeAction'] };

function EditorSession({ initial, writeAction }: EditorProps) {
  const [openedPageId] = useState(initial.pageId);
  const [createdPageId, setCreatedPageId] = useState<string | null>(null);
  // Revalidation can deliver the first row before or after the save reply.
  // Keep the original editor through that transition. Once a page is known,
  // a different row still starts a new editing session.
  const sameNewPage = openedPageId === null &&
    (createdPageId === null || createdPageId === initial.pageId);
  const editorKey = JSON.stringify(sameNewPage ? null : initial.pageId);
  return <Editor key={editorKey} initial={initial} writeAction={writeAction}
    onFirstSave={setCreatedPageId} />;
}

function Editor({ initial, writeAction, onFirstSave }: EditorProps & {
  onFirstSave: (pageId: string) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial.draft);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const { eventId, eventSponsorId, pageId, revision, status, publishedRevision } = saved;
  const dirty = draft !== saved.draft;
  const parsed = partnerPageContent.safeParse(draft);
  const preview = showPreview && parsed.success ? previewPartnerPageContent(parsed.data) : null;
  const current = status === 'PUBLISHED' && revision === publishedRevision;
  const state = status === 'WITHDRAWN' ? 'Withdrawn' : status === 'DRAFT' ? 'Draft'
    : current ? 'Published' : 'Published with unpublished changes';

  function edit(change: Partial<Content>) {
    setShowPreview(false);
    setDraft({ ...draft, ...change });
  }

  async function write(kind: 'save' | 'publish') {
    if (busy || failure || !parsed.success) return;
    const target = { eventId, eventSponsorId, pageId, revision };
    setBusy(true);
    try {
      const result = await writeAction(kind === 'save'
        ? { ...target, kind, draft: parsed.data } : { ...target, kind });
      if (!result.success) {
        setFailure(result.error || 'The server rejected this version.');
      } else if (!result.pageId || (pageId !== null && result.pageId !== pageId) ||
          result.revision !== (kind === 'save' ? revision + 1 : revision)) {
        setFailure('Could not confirm the result.');
      } else if (kind === 'save') {
        if (pageId === null) onFirstSave(result.pageId);
        setSaved({ ...saved, pageId: result.pageId, revision: result.revision, draft: parsed.data });
        setDraft(parsed.data);
      } else {
        setSaved({ ...saved, status: 'PUBLISHED', publishedRevision: result.revision });
      }
    } catch {
      setFailure('Could not confirm the result.');
    } finally {
      setBusy(false);
    }
  }

  function linkFields(title: string, item: typeof blank, change: (next: typeof blank) => void) {
    return <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      <label>{title} label<input className={field} value={item.label}
        onChange={e => change({ ...item, label: e.target.value })} /></label>
      <label>{title} URL<input type="url" className={field} value={item.url}
        onChange={e => change({ ...item, url: e.target.value })} /></label>
    </div>;
  }

  return <section className="min-w-0 space-y-4 rounded-xl border bg-white p-4 text-gray-900">
    <h2 className="text-xl font-semibold">Partner page</h2>
    <p role="status">{state} · Revision {revision}{dirty && ' · Unsaved edits'}{busy && ' · Working…'}</p>
    {failure && <div role="alert" className="space-y-2 rounded-md bg-amber-50 p-3">
      <p>{failure} Copy your edits before reloading.</p>
      <button type="button" className={button} onClick={() => window.location.reload()}>Discard edits and reload</button>
    </div>}
    <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm font-medium">
      <legend className="sr-only">Event-specific information</legend>
      <label>Name<input className={field} value={draft.name} onChange={e => edit({ name: e.target.value })} /></label>
      <label>Logo URL<input className={field} type="url" value={draft.logoUrl ?? ''}
        onChange={e => edit({ logoUrl: e.target.value || null })} /></label>
      <label>Description<textarea rows={4} className={field} value={draft.description ?? ''}
        onChange={e => edit({ description: e.target.value || null })} /></label>
      <label>Website<input className={field} type="url" value={draft.website ?? ''}
        onChange={e => edit({ website: e.target.value || null })} /></label>
      {draft.socialLinks.map((item, i) => <div key={i} className="space-y-2">
        {linkFields('Social ' + (i + 1), item, next =>
          edit({ socialLinks: draft.socialLinks.map((old, j) => i === j ? next : old) }))}
        <button type="button" className={button} onClick={() =>
          edit({ socialLinks: draft.socialLinks.filter((_, j) => j !== i) })}>Remove social {i + 1}</button>
      </div>)}
      <button type="button" className={button} disabled={draft.socialLinks.length >= 12}
        onClick={() => edit({ socialLinks: [...draft.socialLinks, blank] })}>Add social link</button>
      {linkFields('Call to action', draft.callToAction ?? blank, next =>
        edit({ callToAction: next.label || next.url ? next : null }))}
      {!parsed.success && <p role="alert">Check {parsed.error.issues[0].path.join('.')}. Use plain text,
        complete link pairs and public URLs. Logos require HTTPS.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!parsed.success}
          onClick={() => setShowPreview(!showPreview)}>{showPreview ? 'Hide preview' : 'Preview'}</button>
        <button type="button" className={button} disabled={!!failure || !dirty || !parsed.success}
          onClick={() => write('save')}>Save draft</button>
        <button type="button" className={button + ' bg-blue-700 text-white'}
          disabled={!!failure || dirty || current || status === 'WITHDRAWN' || !parsed.success}
          onClick={() => write('publish')}>Publish saved draft</button>
      </div>
    </fieldset>
    {preview && <article aria-label="Page preview" className="space-y-3 border-t pt-4 [overflow-wrap:anywhere]">
      {preview.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview.logoUrl} alt="" referrerPolicy="no-referrer" className="h-16 max-w-full object-contain" />
      )}
      <h3 className="text-xl font-bold">{preview.name}</h3>
      <p className="whitespace-pre-wrap">{preview.description}</p>
      <div className="flex flex-wrap gap-3 underline">
        {preview.website && <a href={preview.website} target="_blank" rel="noreferrer">Website</a>}
        {preview.socialLinks.map((link, i) =>
          <a key={i} href={link.url} target="_blank" rel="noreferrer">{link.label}</a>)}
        {preview.callToAction && <a href={preview.callToAction.url} target="_blank" rel="noreferrer">
          {preview.callToAction.label}</a>}
      </div>
    </article>}
  </section>;
}
