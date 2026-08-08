'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Organizer editor for the "Convince Your Boss" letter (#1062).
 *
 * Only persuasion copy is editable here. The letter's facts — dates, venue,
 * ticket price, early-bird deadline — come from Event/TicketType at render
 * time, which is why there is no field for them: a price typed here would go
 * stale the moment a tier rolls over.
 */

import { useState } from 'react';
import type { Event, EventJustificationConfig } from '@prisma/client';
import { toast } from 'sonner';
import { ExternalLink, Plus, X } from 'lucide-react';
import {
  DEFAULT_VALUE_BULLETS,
  MAX_VALUE_BULLETS,
  parseValueBullets,
} from '@/lib/justification-letter';
import { updateEventJustificationConfig } from '../actions';

interface Props {
  event: Event;
  justificationConfig: EventJustificationConfig | null;
}

const FIELD_CLASS =
  'w-full rounded border border-gray-600 bg-gray-800 px-3 py-2 text-gray-100 focus:border-nebula-500 focus:outline-none';

const LABEL_CLASS = 'mb-1 block text-sm font-medium text-gray-300';

const HELP_CLASS = 'mt-1 text-xs text-gray-500';

export default function ConvinceYourBossSection({
  event,
  justificationConfig,
}: Props) {
  const [enabled, setEnabled] = useState(justificationConfig?.enabled ?? false);
  // Tracks what's actually persisted, separate from the checkbox's local
  // state — the "Preview the page" link must never point at a URL that's
  // still 404ing because only the rest of the form (bullets, ROI, etc.) is
  // gated behind the manual "Save changes" button below.
  const [savedEnabled, setSavedEnabled] = useState(
    justificationConfig?.enabled ?? false
  );
  const [togglingEnabled, setTogglingEnabled] = useState(false);
  const [bullets, setBullets] = useState<string[]>(() => {
    const parsed = parseValueBullets(justificationConfig?.valueBullets);
    return parsed.length > 0 ? parsed : [...DEFAULT_VALUE_BULLETS];
  });
  const [roiHourlyRate, setRoiHourlyRate] = useState(
    justificationConfig?.roiHourlyRate?.toString() ?? ''
  );
  const [roiHoursSavedPerWeek, setRoiHoursSavedPerWeek] = useState(
    justificationConfig?.roiHoursSavedPerWeek?.toString() ?? ''
  );
  const [showRoiMath, setShowRoiMath] = useState(
    justificationConfig?.showRoiMath ?? true
  );
  const [showKnowledgeShare, setShowKnowledgeShare] = useState(
    justificationConfig?.showKnowledgeShare ?? true
  );
  const [receiptLine, setReceiptLine] = useState(
    justificationConfig?.receiptLine ?? ''
  );
  const [introOverride, setIntroOverride] = useState(
    justificationConfig?.introOverride ?? ''
  );
  const [closingOverride, setClosingOverride] = useState(
    justificationConfig?.closingOverride ?? ''
  );
  const [saving, setSaving] = useState(false);

  const roiIncomplete =
    showRoiMath &&
    (roiHourlyRate.trim() === '' || roiHoursSavedPerWeek.trim() === '');

  function updateBullet(index: number, value: string) {
    setBullets((prev) => prev.map((b, i) => (i === index ? value : b)));
  }

  function removeBullet(index: number) {
    setBullets((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSave() {
    setSaving(true);
    try {
      await updateEventJustificationConfig(event.id, {
        enabled,
        valueBullets: bullets,
        roiHourlyRate: roiHourlyRate.trim() ? Number(roiHourlyRate) : null,
        roiHoursSavedPerWeek: roiHoursSavedPerWeek.trim()
          ? Number(roiHoursSavedPerWeek)
          : null,
        showRoiMath,
        showKnowledgeShare,
        receiptLine,
        introOverride,
        closingOverride,
      });
      setSavedEnabled(enabled);
      toast.success('Convince Your Boss settings saved');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not save settings'
      );
    } finally {
      setSaving(false);
    }
  }

  // The publish checkbox saves itself the moment it's toggled, independent
  // of the rest of the form's manual "Save changes" — checking the box is
  // the one action an organizer expects to take effect immediately (it's
  // phrased as "publish", not "stage a change"), and the page going live is
  // the whole point of checking it. Everything else on this form (bullets,
  // ROI inputs, overrides) still batches behind the explicit save button.
  async function handleToggleEnabled(next: boolean) {
    setEnabled(next);
    setTogglingEnabled(true);
    try {
      await updateEventJustificationConfig(event.id, {
        enabled: next,
        valueBullets: bullets,
        roiHourlyRate: roiHourlyRate.trim() ? Number(roiHourlyRate) : null,
        roiHoursSavedPerWeek: roiHoursSavedPerWeek.trim()
          ? Number(roiHoursSavedPerWeek)
          : null,
        showRoiMath,
        showKnowledgeShare,
        receiptLine,
        introOverride,
        closingOverride,
      });
      setSavedEnabled(next);
      toast.success(
        next
          ? 'Convince Your Boss page is now live'
          : 'Convince Your Boss page unpublished'
      );
    } catch (error) {
      setEnabled(!next);
      toast.error(
        error instanceof Error
          ? error.message
          : 'Could not update the publish state'
      );
    } finally {
      setTogglingEnabled(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Convince Your Boss</h2>
        <p className="mt-1 text-sm text-gray-400">
          A public page where an attendee fills in a few fields and gets a
          ready-to-send letter asking their manager to approve the trip. Dates,
          venue, ticket price, and the early-bird deadline are pulled from this
          event automatically — you only write the persuasion copy.
        </p>
      </div>

      {/* Enable ------------------------------------------------------------ */}
      <label className="flex items-start gap-3 rounded border border-gray-700 bg-gray-800/50 p-4">
        <input
          type="checkbox"
          checked={enabled}
          disabled={togglingEnabled}
          onChange={(e) => handleToggleEnabled(e.target.checked)}
          className="mt-1 h-4 w-4"
        />
        <span>
          <span className="block font-medium text-gray-100">
            Publish the Convince Your Boss page
          </span>
          <span className={HELP_CLASS}>
            Saves immediately. When on, the page is live at{' '}
            <code className="text-gray-400">
              /events/{event.slug}/convince-your-boss
            </code>
            .
          </span>
        </span>
      </label>

      {togglingEnabled ? (
        <p className="text-sm text-gray-400">Saving…</p>
      ) : savedEnabled ? (
        <a
          href={`/events/${event.slug}/convince-your-boss`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-sm font-medium text-nebula-400 hover:underline"
        >
          Preview the page
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      ) : null}

      {/* Value bullets ----------------------------------------------------- */}
      <div>
        <span className={LABEL_CLASS}>What the organization gets</span>
        <p className="mb-2 text-xs text-gray-500">
          Up to {MAX_VALUE_BULLETS} bullets, in the order they appear. Leave
          these as-is and the letter still reads well.
        </p>
        <div className="space-y-2">
          {bullets.map((bullet, index) => (
            <div key={index} className="flex gap-2">
              <input
                className={FIELD_CLASS}
                value={bullet}
                onChange={(e) => updateBullet(index, e.target.value)}
                aria-label={`Value bullet ${index + 1}`}
              />
              <button
                type="button"
                onClick={() => removeBullet(index)}
                className="shrink-0 rounded border border-gray-600 px-2 text-gray-400 hover:bg-gray-700 hover:text-white"
                aria-label={`Remove bullet ${index + 1}`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        {bullets.length < MAX_VALUE_BULLETS && (
          <button
            type="button"
            onClick={() => setBullets((prev) => [...prev, ''])}
            className="mt-2 inline-flex items-center gap-1 text-sm text-nebula-400 hover:underline"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add bullet
          </button>
        )}
      </div>

      {/* ROI ---------------------------------------------------------------- */}
      <div className="rounded border border-gray-700 p-4">
        <label className="flex items-center gap-3">
          <input
            type="checkbox"
            checked={showRoiMath}
            onChange={(e) => setShowRoiMath(e.target.checked)}
            className="h-4 w-4"
          />
          <span className="font-medium text-gray-100">
            Include the back-of-napkin ROI math
          </span>
        </label>

        {showRoiMath && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLASS} htmlFor="cyb-rate">
                Loaded hourly rate (USD)
              </label>
              <input
                id="cyb-rate"
                type="number"
                min={1}
                className={FIELD_CLASS}
                value={roiHourlyRate}
                onChange={(e) => setRoiHourlyRate(e.target.value)}
              />
            </div>
            <div>
              <label className={LABEL_CLASS} htmlFor="cyb-hours">
                Hours saved per week
              </label>
              <input
                id="cyb-hours"
                type="number"
                min={1}
                className={FIELD_CLASS}
                value={roiHoursSavedPerWeek}
                onChange={(e) => setRoiHoursSavedPerWeek(e.target.value)}
              />
            </div>
          </div>
        )}

        {roiIncomplete && (
          <p className="mt-3 text-xs text-amber-400">
            Both values are required for the ROI paragraph. Until then it is
            left out of the letter entirely rather than shown with a
            placeholder.
          </p>
        )}
      </div>

      {/* Knowledge share ----------------------------------------------------- */}
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={showKnowledgeShare}
          onChange={(e) => setShowKnowledgeShare(e.target.checked)}
          className="h-4 w-4"
        />
        <span className="text-gray-100">
          Offer to run a team debrief afterward
        </span>
      </label>

      {/* Optional overrides --------------------------------------------------- */}
      <div className="space-y-4">
        <div>
          <label className={LABEL_CLASS} htmlFor="cyb-receipt">
            Expense-receipt line <span className="text-gray-500">(optional)</span>
          </label>
          <input
            id="cyb-receipt"
            className={FIELD_CLASS}
            value={receiptLine}
            onChange={(e) => setReceiptLine(e.target.value)}
            placeholder={
              event.supportEmail
                ? `Defaults to a line pointing at ${event.supportEmail}`
                : 'Add a support email to this event for an automatic default'
            }
          />
          <p className={HELP_CLASS}>
            Tells the manager an expense-ready receipt is available.
          </p>
        </div>

        <div>
          <label className={LABEL_CLASS} htmlFor="cyb-intro">
            Opening paragraph override{' '}
            <span className="text-gray-500">(optional)</span>
          </label>
          <textarea
            id="cyb-intro"
            rows={3}
            className={FIELD_CLASS}
            value={introOverride}
            onChange={(e) => setIntroOverride(e.target.value)}
          />
          <p className={HELP_CLASS}>
            Replaces the generated opening. Note this also drops the automatic
            date, venue, and price sentence — write them in yourself if you
            override it.
          </p>
        </div>

        <div>
          <label className={LABEL_CLASS} htmlFor="cyb-closing">
            Closing paragraph override{' '}
            <span className="text-gray-500">(optional)</span>
          </label>
          <textarea
            id="cyb-closing"
            rows={2}
            className={FIELD_CLASS}
            value={closingOverride}
            onChange={(e) => setClosingOverride(e.target.value)}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className="rounded bg-nebula-600 px-4 py-2 font-medium text-white transition hover:bg-nebula-700 disabled:opacity-50"
      >
        {saving ? 'Saving…' : 'Save changes'}
      </button>
    </div>
  );
}
