'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { Event } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { updateTracking } from '../actions';
import {
  safeGaMeasurementId,
  safeLinkedinPartnerId,
  safeMetaPixelId,
} from '@/lib/analytics-ids';
import { toast } from 'sonner';

interface TrackingSectionProps {
  event: Event;
}

function Field({
  id,
  label,
  fieldKey,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  fieldKey: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1 flex items-center gap-1.5 text-sm font-medium text-gray-300"
      >
        {label}
        <FieldHelp fieldKey={fieldKey} label={label} />
      </label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-describedby={fieldHelpDescribedById(fieldKey)}
        className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
      />
    </div>
  );
}

export default function TrackingSection({ event }: TrackingSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [ga, setGa] = useState(event.gaMeasurementId || '');
  const [pixel, setPixel] = useState(event.metaPixelId || '');
  const [li, setLi] = useState(event.linkedinPartnerId || '');
  const [custom, setCustom] = useState(event.customHeadScripts || '');

  const handleSave = async () => {
    if (ga.trim() && !safeGaMeasurementId(ga)) {
      toast.error('GA4 Measurement ID should look like G-XXXXXXXXXX');
      return;
    }
    if (pixel.trim() && !safeMetaPixelId(pixel)) {
      toast.error('Meta Pixel ID should be numeric, e.g. 123456789012345');
      return;
    }
    if (li.trim() && !safeLinkedinPartnerId(li)) {
      toast.error('LinkedIn Partner ID should be numeric, e.g. 1234567');
      return;
    }
    setIsLoading(true);
    try {
      const result = await updateTracking(event.id, {
        gaMeasurementId: ga.trim() || null,
        metaPixelId: pixel.trim() || null,
        linkedinPartnerId: li.trim() || null,
        customHeadScripts: custom.trim() || null,
      });
      if (result.ok === false) {
        toast.error(result.error);
        return;
      }
      toast.success('Tracking configuration updated');
    } catch (error) {
      toast.error('Failed to update tracking configuration');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "tracking",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-semibold text-white">Tracking & Pixels</h2>
        <p className="mt-1 text-sm text-gray-400">
          Optional analytics and ad tags on this event&apos;s public pages. Built-in
          first-party analytics (the Traffic tab) work without any of these.
        </p>
      </div>

      <Field
        id="tracking-ga"
        label="Google Analytics 4 — Measurement ID"
        fieldKey="tracking.gaMeasurementId"
        value={ga}
        onChange={setGa}
        placeholder="G-XXXXXXXXXX"
      />
      <Field
        id="tracking-meta"
        label="Meta Pixel ID"
        fieldKey="tracking.metaPixelId"
        value={pixel}
        onChange={setPixel}
        placeholder="123456789012345"
      />
      <Field
        id="tracking-linkedin"
        label="LinkedIn Insight Tag — Partner ID"
        fieldKey="tracking.linkedinPartnerId"
        value={li}
        onChange={setLi}
        placeholder="1234567"
      />

      <div>
        <label
          htmlFor="tracking-custom"
          className="mb-1 flex items-center gap-1.5 text-sm font-medium text-gray-300"
        >
          Other platforms — custom snippets
          <FieldHelp
            fieldKey="tracking.customHeadScripts"
            label="Other platforms — custom snippets"
          />
        </label>
        <textarea
          id="tracking-custom"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          rows={6}
          placeholder={'<script src="https://www.googletagmanager.com/..." async></script>'}
          aria-describedby={fieldHelpDescribedById('tracking.customHeadScripts')}
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 font-mono text-xs text-white"
        />
      </div>

      <button
        onClick={handleSave}
        disabled={isLoading}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
      >
        {isLoading ? 'Saving…' : 'Save Tracking'}
      </button>
    </div>
  );
}
