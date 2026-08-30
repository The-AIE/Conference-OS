'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { toast } from 'sonner';
import { saveCfpCommunicationSettings } from '@/app/(public)/events/[eventSlug]/cfp/actions';
import {
  CFP_TEMPLATE_TOKENS,
  type CfpCommunicationSettingsInput,
} from '@/lib/cfp-templates';

type Props = {
  eventId: string;
  initialSettings: CfpCommunicationSettingsInput;
  readOnly?: boolean;
};

const TEMPLATE_SECTIONS = [
  { key: 'received', label: 'Proposal received' },
  { key: 'accepted', label: 'Proposal accepted' },
  { key: 'declined', label: 'Proposal declined' },
] as const;

export function CfpCommunicationSettings({
  eventId,
  initialSettings,
  readOnly = false,
}: Props) {
  const [settings, setSettings] =
    useState<CfpCommunicationSettingsInput>(initialSettings);
  const [saving, setSaving] = useState(false);

  const setField = <K extends keyof CfpCommunicationSettingsInput>(
    key: K,
    value: CfpCommunicationSettingsInput[K]
  ) => setSettings((current) => ({ ...current, [key]: value }));

  const save = async () => {
    if (readOnly || saving) return;
    setSaving(true);
    try {
      const result = await saveCfpCommunicationSettings(eventId, settings);
      if (!result.success || !result.data) {
        toast.error(result.error || 'Failed to save CFP communication settings');
        return;
      }
      setSettings(result.data);
      toast.success('CFP communication settings saved');
    } catch {
      toast.error('Failed to save CFP communication settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="rounded-lg border border-gray-700 bg-gray-800" data-testid="cfp-communication-settings">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-white">
        CFP communication templates
      </summary>
      <div className="space-y-5 border-t border-gray-700 p-4">
        <p className="text-sm text-gray-400">
          Copy is scoped to this event. Supported merge fields:{' '}
          <span className="font-mono text-xs text-gray-300">
            {CFP_TEMPLATE_TOKENS.map((token) => `{{${token}}}`).join(', ')}
          </span>
        </p>

        <div className="grid gap-4 md:grid-cols-3">
          <TemplateInput
            label="Review window"
            value={settings.reviewWindowText}
            onChange={(value) => setField('reviewWindowText', value)}
            disabled={readOnly}
          />
          <TemplateInput
            label="Decision date"
            value={settings.decisionDateText}
            onChange={(value) => setField('decisionDateText', value)}
            disabled={readOnly}
          />
          <TemplateInput
            label="Accepted next steps"
            value={settings.acceptedNextStepsText}
            onChange={(value) => setField('acceptedNextStepsText', value)}
            disabled={readOnly}
          />
        </div>

        {TEMPLATE_SECTIONS.map(({ key, label }) => {
          const subjectKey = `${key}Subject` as const;
          const bodyKey = `${key}Body` as const;
          return (
            <fieldset key={key} className="space-y-3 rounded border border-gray-700 p-3">
              <legend className="px-1 text-sm font-semibold text-gray-200">{label}</legend>
              <TemplateInput
                label="Subject"
                value={settings[subjectKey]}
                onChange={(value) => setField(subjectKey, value)}
                disabled={readOnly}
              />
              <label className="block text-xs font-medium text-gray-300">
                Body
                <textarea
                  value={settings[bodyKey]}
                  onChange={(event) => setField(bodyKey, event.target.value)}
                  disabled={readOnly}
                  rows={7}
                  className="mt-1 w-full rounded border border-gray-600 bg-gray-900 px-3 py-2 font-mono text-sm text-white disabled:opacity-60"
                  data-testid={`cfp-${key}-body`}
                />
              </label>
            </fieldset>
          );
        })}

        {!readOnly ? (
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save communication templates'}
          </button>
        ) : null}
      </div>
    </details>
  );
}

function TemplateInput({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="block text-xs font-medium text-gray-300">
      {label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="mt-1 w-full rounded border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white disabled:opacity-60"
      />
    </label>
  );
}
