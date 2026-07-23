'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import {
  Sparkles,
  CheckCircle2,
  XCircle,
  Loader2,
  Eye,
  EyeOff,
  Edit2,
  Download,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  exportRecapsForBeehiiv,
  generateSessionRecaps,
  updateSessionRecap,
  type GenerateRecapsResult,
} from './actions';

interface SessionRecapRow {
  id: string;
  title: string;
  speakerName: string | null;
  sessionType: string;
  hasRecording: boolean;
  recapSummary: string | null;
  newsletterSummary: string | null;
  recapAiGeneratedAt: string | null;
  recapPublished: boolean;
  trackName: string | null;
}

interface Props {
  eventSlug: string;
  sessions: SessionRecapRow[];
}

export default function RecapManagerClient({
  eventSlug,
  sessions: initialSessions,
}: Props) {
  const [sessions, setSessions] = useState(initialSessions);
  const [genResult, setGenResult] = useState<GenerateRecapsResult | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({
    recapSummary: '',
    newsletterSummary: '',
  });
  const [savingId, setSavingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const published = sessions.filter((s) => s.recapPublished).length;
  const ready = sessions.filter(
    (s) => s.recapSummary && !s.recapPublished
  ).length;
  const empty = sessions.filter((s) => !s.recapSummary).length;

  const handleGenerateAll = () => {
    setActionError(null);
    setGenResult(null);
    startTransition(async () => {
      try {
        const result = await generateSessionRecaps(eventSlug);
        setGenResult(result);
        // Reload so AI drafts appear without a full navigation stack fight.
        window.location.reload();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    });
  };

  const handleGenerateOne = (sessionId: string) => {
    setActionError(null);
    setGenResult(null);
    startTransition(async () => {
      try {
        const result = await generateSessionRecaps(eventSlug, [sessionId]);
        setGenResult(result);
        window.location.reload();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    });
  };

  const handleTogglePublish = (session: SessionRecapRow) => {
    setSavingId(session.id);
    setActionError(null);
    startTransition(async () => {
      try {
        await updateSessionRecap(eventSlug, session.id, {
          recapPublished: !session.recapPublished,
        });
        setSessions((prev) =>
          prev.map((s) =>
            s.id === session.id
              ? { ...s, recapPublished: !session.recapPublished }
              : s
          )
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingId(null);
      }
    });
  };

  const handleStartEdit = (session: SessionRecapRow) => {
    setEditingId(session.id);
    setEditDraft({
      recapSummary: session.recapSummary ?? '',
      newsletterSummary: session.newsletterSummary ?? '',
    });
  };

  const handleSaveEdit = (sessionId: string) => {
    setSavingId(sessionId);
    setActionError(null);
    startTransition(async () => {
      try {
        await updateSessionRecap(eventSlug, sessionId, {
          recapSummary: editDraft.recapSummary,
          newsletterSummary: editDraft.newsletterSummary,
        });
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  recapSummary: editDraft.recapSummary || null,
                  newsletterSummary: editDraft.newsletterSummary || null,
                }
              : s
          )
        );
        setEditingId(null);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingId(null);
      }
    });
  };

  const handleExportBeehiiv = (includeDrafts: boolean) => {
    setActionError(null);
    startTransition(async () => {
      try {
        const { filename, markdown } = await exportRecapsForBeehiiv(eventSlug, {
          includeDrafts,
        });
        const blob = new Blob([markdown], {
          type: 'text/markdown;charset=utf-8',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="size-4 text-green-500" />
            {published} published
          </span>
          <span className="flex items-center gap-1.5">
            <EyeOff className="size-4 text-amber-500" />
            {ready} ready to publish
          </span>
          <span className="flex items-center gap-1.5">
            <XCircle className="size-4 text-gray-400" />
            {empty} no recap yet
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleExportBeehiiv(false)}
            disabled={isPending || published === 0}
            className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50"
          >
            <Download className="size-4" />
            Export published (Beehiiv)
          </button>
          <button
            type="button"
            onClick={() => handleExportBeehiiv(true)}
            disabled={isPending}
            className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50"
          >
            <Download className="size-4" />
            Export all drafts
          </button>
          <button
            type="button"
            onClick={handleGenerateAll}
            disabled={isPending || sessions.length === 0}
            className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-purple-700 disabled:opacity-50"
          >
            {isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Sparkles className="size-4" />
            )}
            {isPending ? 'Working…' : 'Generate all recaps (AI)'}
          </button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        AI never auto-publishes. Review each draft, edit voice if needed, then
        publish to the public recap page. Beehiiv export is a markdown download
        for paste into a draft post — it does not call Beehiiv APIs.
      </p>

      {actionError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {actionError}
        </div>
      )}

      {genResult && (
        <div
          className={`rounded-lg border p-4 text-sm ${
            genResult.errors.length
              ? 'border-amber-300 bg-amber-50 text-amber-900'
              : 'border-green-300 bg-green-50 text-green-900'
          }`}
        >
          Generated {genResult.generated} recaps, {genResult.skipped} skipped.
          {genResult.warnings.length > 0 && (
            <ul className="mt-2 list-inside list-disc text-xs">
              {genResult.warnings.map((w, i) => (
                <li key={`w-${i}`}>{w}</li>
              ))}
            </ul>
          )}
          {genResult.errors.length > 0 && (
            <ul className="mt-2 list-inside list-disc text-xs">
              {genResult.errors.map((e, i) => (
                <li key={`e-${i}`}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="space-y-3">
        {sessions.length === 0 && (
          <Card>
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              No published sessions yet. Publish sessions on the schedule first,
              attach recordings via intake when available, then generate recaps.
            </CardContent>
          </Card>
        )}

        {sessions.map((session) => (
          <Card
            key={session.id}
            className={session.recapPublished ? 'border-green-200' : undefined}
          >
            <CardContent className="space-y-3 pt-4 pb-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold leading-snug text-foreground">
                      {session.title}
                    </p>
                    {session.trackName && (
                      <Badge variant="outline" className="text-xs">
                        {session.trackName}
                      </Badge>
                    )}
                    {session.hasRecording && (
                      <Badge variant="secondary" className="text-xs">
                        Recording
                      </Badge>
                    )}
                    {session.recapPublished && (
                      <Badge className="border-green-200 bg-green-50 text-xs text-green-700">
                        Published
                      </Badge>
                    )}
                    {session.recapAiGeneratedAt && !session.recapPublished && (
                      <Badge variant="secondary" className="text-xs">
                        Draft (AI)
                      </Badge>
                    )}
                  </div>
                  {session.speakerName && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {session.speakerName}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleGenerateOne(session.id)}
                    disabled={isPending}
                    className="rounded-md px-2 py-1 text-xs font-medium text-purple-700 hover:bg-purple-50 disabled:opacity-50"
                    title="Generate AI draft for this session"
                  >
                    <Sparkles className="size-3.5" />
                  </button>
                  {(session.recapSummary || session.newsletterSummary) && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleStartEdit(session)}
                        className="rounded p-1.5 text-gray-400 hover:text-gray-700"
                        title="Edit recap"
                      >
                        <Edit2 className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTogglePublish(session)}
                        disabled={savingId === session.id || isPending}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                          session.recapPublished
                            ? 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            : 'bg-green-600 text-white hover:bg-green-700'
                        }`}
                      >
                        {session.recapPublished ? (
                          <>
                            <EyeOff className="size-3.5" /> Unpublish
                          </>
                        ) : (
                          <>
                            <Eye className="size-3.5" /> Publish
                          </>
                        )}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {editingId === session.id ? (
                <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      Recap paragraph (public page)
                    </span>
                    <textarea
                      value={editDraft.recapSummary}
                      onChange={(e) =>
                        setEditDraft((d) => ({
                          ...d,
                          recapSummary: e.target.value,
                        }))
                      }
                      rows={3}
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      Newsletter summary (Beehiiv export)
                    </span>
                    <textarea
                      value={editDraft.newsletterSummary}
                      onChange={(e) =>
                        setEditDraft((d) => ({
                          ...d,
                          newsletterSummary: e.target.value,
                        }))
                      }
                      rows={4}
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                    />
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleSaveEdit(session.id)}
                      disabled={savingId === session.id}
                      className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-md border px-3 py-1.5 text-xs font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {session.recapSummary ? (
                    <p className="text-sm leading-relaxed text-foreground">
                      {session.recapSummary}
                    </p>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">
                      No recap draft yet.
                    </p>
                  )}
                  {session.newsletterSummary && (
                    <div className="rounded-md border border-dashed bg-background/60 p-3">
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Newsletter block
                      </p>
                      <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                        {session.newsletterSummary}
                      </p>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
