'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  IdCard,
  Loader2,
  XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  buildSpeakerCardQaReport,
  defaultExportSelection,
  selectCardsForExport,
  speakerCardSetNameSizesConsistent,
  type SpeakerCardQaStatus,
  type SpeakerCardStudioRow,
} from '@/lib/speaker-card-studio';
import { buildZipStore } from '@/lib/zip-store';

const FILTERS: Array<{ id: 'all' | SpeakerCardQaStatus; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'fail', label: 'Fail' },
  { id: 'warn', label: 'Warn' },
  { id: 'pass', label: 'Pass' },
];

const STATUS_STYLES: Record<SpeakerCardQaStatus, string> = {
  pass: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warn: 'border-amber-200 bg-amber-50 text-amber-900',
  fail: 'border-rose-200 bg-rose-50 text-rose-800',
};

function statusIcon(status: SpeakerCardQaStatus) {
  if (status === 'pass') return <CheckCircle2 className="size-3.5" aria-hidden />;
  if (status === 'warn') return <AlertTriangle className="size-3.5" aria-hidden />;
  return <XCircle className="size-3.5" aria-hidden />;
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function SpeakerCardsClient({
  event,
  cards,
  readOnly,
}: {
  event: { id: string; name: string; slug: string };
  cards: SpeakerCardStudioRow[];
  readOnly: boolean;
}) {
  const [filter, setFilter] = useState<'all' | SpeakerCardQaStatus>('all');
  const [includeFailing, setIncludeFailing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() =>
    defaultExportSelection(cards),
  );
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const counts = useMemo(() => {
    const summary = { total: cards.length, pass: 0, warn: 0, fail: 0 };
    for (const card of cards) summary[card.qaStatus] += 1;
    return summary;
  }, [cards]);

  const visible = useMemo(
    () =>
      filter === 'all' ? cards : cards.filter((card) => card.qaStatus === filter),
    [cards, filter],
  );

  const nameSizesConsistent = useMemo(
    () =>
      speakerCardSetNameSizesConsistent(
        cards.filter((card) => card.sessionId).map((card) => card.speakerName),
      ),
    [cards],
  );

  const selectedExport = useMemo(
    () => selectCardsForExport(cards, selectedIds, { includeFailing }),
    [cards, selectedIds, includeFailing],
  );

  function toggle(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectVisibleExportable() {
    const next = new Set(selectedIds);
    for (const card of selectCardsForExport(
      visible,
      new Set(visible.map((row) => row.id)),
      { includeFailing },
    )) {
      next.add(card.id);
    }
    setSelectedIds(next);
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  async function exportSelected() {
    setError(null);
    const chosen = selectCardsForExport(cards, selectedIds, { includeFailing });
    if (chosen.length === 0) {
      setError('Select at least one exportable card. Failing cards are skipped unless you include them.');
      return;
    }

    setExporting(true);
    try {
      const files: Array<{ name: string; data: Uint8Array }> = [];
      const failed: string[] = [];

      for (const card of chosen) {
        if (!card.cardImageUrl) {
          failed.push(card.speakerName);
          continue;
        }
        const response = await fetch(card.cardImageUrl, { cache: 'no-store' });
        if (!response.ok) {
          failed.push(card.speakerName);
          continue;
        }
        const buffer = new Uint8Array(await response.arrayBuffer());
        files.push({ name: card.downloadName, data: buffer });
      }

      if (files.length === 0) {
        setError(
          failed.length
            ? `None of the selected cards could be fetched (${failed.slice(0, 3).join(', ')}). Publish the sessions and try again.`
            : 'Nothing to export.',
        );
        return;
      }

      const zip = buildZipStore(files);
      const zipBytes = new Uint8Array(zip.byteLength);
      zipBytes.set(zip);
      downloadBlob(
        `${event.slug}-speaker-cards.zip`,
        new Blob([zipBytes], { type: 'application/zip' }),
      );
      if (failed.length > 0) {
        setError(
          `Exported ${files.length} card${files.length === 1 ? '' : 's'}. Skipped ${failed.length} that the renderer could not produce.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  function downloadReport() {
    const report = buildSpeakerCardQaReport(
      event.slug,
      cards,
      new Date().toISOString(),
    );
    downloadBlob(
      `${event.slug}-speaker-cards-qa.json`,
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    );
  }

  return (
    <div
      className="mx-auto max-w-6xl space-y-8 px-4 py-8"
      data-testid="speaker-card-studio"
    >
      <header>
        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">
          {event.name}
        </p>
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-white">
          <IdCard className="size-6 text-nebula-400" aria-hidden />
          Speaker cards
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-gray-400">
          Preview every speaker card from the live renderer, catch missing
          headshots and overlong names before they ship, then download a zip
          of the ones that pass.
        </p>
        {readOnly && (
          <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Demo preview is read-only. Downloads still use the public card
            renderer for published sessions.
          </p>
        )}
      </header>

      <div className="flex flex-wrap gap-3 text-sm">
        <Stat label="Cards" value={counts.total} />
        <Stat label="Pass" value={counts.pass} tone="pass" />
        <Stat label="Warn" value={counts.warn} tone="warn" />
        <Stat label="Fail" value={counts.fail} tone="fail" />
      </div>

      {!nameSizesConsistent && (
        <p
          role="status"
          className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          Name sizes are not consistent across this set. Long names step down
          on the card; shorten them so every speaker uses the same size.
        </p>
      )}

      {error && (
        <div
          role="status"
          className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label="Filter by QA state"
        >
          {FILTERS.map((item) => {
            const count =
              item.id === 'all' ? counts.total : counts[item.id];
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(item.id)}
                className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition ${
                  active
                    ? 'border-nebula-400 bg-nebula-50 text-nebula-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                }`}
              >
                {item.label}
                <span className="ml-1.5 text-xs text-slate-500">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={includeFailing}
              onChange={(event) => setIncludeFailing(event.target.checked)}
            />
            Include failing cards
          </label>
          <Button type="button" variant="outline" size="sm" onClick={selectVisibleExportable}>
            Select visible
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={clearSelection}>
            Clear
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={downloadReport}>
            QA report (JSON)
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void exportSelected()}
            disabled={exporting || selectedExport.length === 0}
          >
            {exporting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
            Download {selectedExport.length || ''} selected
          </Button>
        </div>
      </div>

      {visible.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-slate-500">
            {cards.length === 0
              ? 'Add speakers to the schedule (or accept a CFP talk) to generate cards.'
              : 'No cards match this QA filter.'}
          </CardContent>
        </Card>
      ) : (
        <ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((card) => {
            const selected = selectedIds.has(card.id);
            return (
              <li key={card.id}>
                <Card
                  className="overflow-hidden bg-white"
                  data-testid="speaker-card-studio-tile"
                  data-qa-status={card.qaStatus}
                >
                  <div className="relative bg-slate-950">
                    {card.cardImageUrl ? (
                      // The OG renderer is the source of truth; preview it, do not redraw it.
                      // eslint-disable-next-line @next/next/no-img-element -- live OG preview, not a CMS asset
                      <img
                        src={card.cardImageUrl}
                        alt={`Speaker card for ${card.speakerName}`}
                        className="w-full"
                        style={{ aspectRatio: '1200/630', objectFit: 'cover' }}
                      />
                    ) : (
                      <div
                        className="flex aspect-[1200/630] items-center justify-center px-6 text-center text-sm text-slate-300"
                        role="img"
                        aria-label={`No live preview for ${card.speakerName}`}
                      >
                        Card cannot render yet. Publish the session (and the
                        schedule) to preview the live image.
                      </div>
                    )}
                    <label className="absolute top-3 left-3 flex items-center gap-2 rounded-md bg-white/95 px-2 py-1 text-xs font-medium text-slate-800 shadow-sm">
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggle(card.id)}
                        aria-label={`Select ${card.speakerName}`}
                      />
                      Select
                    </label>
                  </div>
                  <CardContent className="space-y-3 pt-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">
                          {card.speakerName}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-sm text-slate-600">
                          {card.sessionTitle}
                        </p>
                        {card.speakerTitle && (
                          <p className="mt-0.5 truncate text-xs text-slate-500">
                            {card.speakerTitle}
                          </p>
                        )}
                      </div>
                      <Badge
                        variant="outline"
                        data-testid="speaker-card-qa-status"
                        className={STATUS_STYLES[card.qaStatus]}
                      >
                        {statusIcon(card.qaStatus)}
                        {card.qaStatus}
                      </Badge>
                    </div>

                    {card.findings.length > 0 && (
                      <ul className="space-y-1 text-xs text-slate-600">
                        {card.findings.map((finding) => (
                          <li key={`${card.id}-${finding.code}-${finding.message}`}>
                            <span className="font-medium text-slate-800">
                              {finding.code.replaceAll('_', ' ')}
                            </span>
                            {': '}
                            {finding.message}
                          </li>
                        ))}
                      </ul>
                    )}

                    {card.cardImageUrl && (
                      <a
                        href={card.cardImageUrl}
                        download={card.downloadName}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-nebula-700 hover:underline"
                      >
                        <Download className="size-3.5" aria-hidden />
                        Download PNG
                      </a>
                    )}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: SpeakerCardQaStatus;
}) {
  const toneClass =
    tone === 'pass'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : tone === 'warn'
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : tone === 'fail'
          ? 'border-rose-200 bg-rose-50 text-rose-800'
          : 'border-slate-200 bg-white text-slate-800';
  return (
    <div className={`rounded-lg border px-3 py-2 ${toneClass}`}>
      <p className="text-xs uppercase tracking-wide opacity-70">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  );
}
