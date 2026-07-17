'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Event } from '@prisma/client';
import { updateTracking } from '../actions';
import { toast } from 'sonner';

interface TrackingSectionProps {
  event: Event;
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  help,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  help: string;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-300">{label}</label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
      />
      <p className="mt-1 text-xs text-gray-500">{help}</p>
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
    if (ga && !/^G-[A-Z0-9]+$/i.test(ga.trim())) {
      toast.error('GA4 Measurement ID should look like G-XXXXXXXXXX');
      return;
    }
    setIsLoading(true);
    try {
      await updateTracking(event.id, {
        gaMeasurementId: ga.trim() || null,
        metaPixelId: pixel.trim() || null,
        linkedinPartnerId: li.trim() || null,
        customHeadScripts: custom.trim() || null,
      });
      toast.success('Tracking configuration updated');
    } catch (error) {
      toast.error('Failed to update tracking configuration');
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-semibold text-white">Tracking & Pixels</h2>
        <p className="mt-1 text-sm text-gray-400">
          Third-party analytics and advertising tags injected on this event&apos;s public
          pages. Built-in first-party analytics (the Traffic tab) work without any of these.
        </p>
      </div>

      <Field
        label="Google Analytics 4 — Measurement ID"
        value={ga}
        onChange={setGa}
        placeholder="G-XXXXXXXXXX"
        help="Admin → Data streams → Web stream → Measurement ID."
      />
      <Field
        label="Meta Pixel ID"
        value={pixel}
        onChange={setPixel}
        placeholder="123456789012345"
        help="Meta Events Manager → Data sources → your pixel ID (numbers only)."
      />
      <Field
        label="LinkedIn Insight Tag — Partner ID"
        value={li}
        onChange={setLi}
        placeholder="1234567"
        help="LinkedIn Campaign Manager → Analyze → Insight Tag."
      />

      <div>
        <label className="mb-1 block text-sm font-medium text-gray-300">
          Other platforms — custom snippets
        </label>
        <textarea
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          rows={6}
          placeholder={'<script>/* TikTok, X, Reddit, etc. */</script>'}
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 font-mono text-xs text-white"
        />
        <p className="mt-1 text-xs text-gray-500">
          Raw HTML injected on every public page of this event. Only paste snippets from
          platforms you trust — this executes on your visitors&apos; browsers.
        </p>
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
