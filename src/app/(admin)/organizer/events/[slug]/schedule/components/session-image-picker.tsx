'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState, useCallback } from 'react';
import { Sparkles, RefreshCw, Check, X, Loader2 } from 'lucide-react';

interface SuggestedImage {
  url: string;
  alt: string;
  keyword: string;
}

interface SessionImagePickerProps {
  /** The session id — used to call the suggest-images API */
  sessionId: string | undefined;
  /** Currently selected image URL (controlled) */
  value: string;
  /** Called when user picks an image or manually edits the URL */
  onChange: (url: string) => void;
}

/**
 * SessionImagePicker — AI-assisted feature image gallery for the session modal.
 *
 * Renders:
 *  - A URL text input (direct entry / paste)
 *  - An image preview of the current value
 *  - A "Suggest images" button that calls the suggest-images API
 *  - A 2×3 thumbnail grid of AI-suggested Unsplash images to pick from
 *
 * Works without ANTHROPIC_API_KEY — falls back to Picsum photos.
 * Works without a saved sessionId (create mode) — button is disabled until
 * the session is created.
 */
export default function SessionImagePicker({
  sessionId,
  value,
  onChange,
}: SessionImagePickerProps) {
  const [suggestions, setSuggestions] = useState<SuggestedImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showGallery, setShowGallery] = useState(false);

  const fetchSuggestions = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    setShowGallery(true);

    try {
      const res = await fetch(`/api/admin/sessions/${sessionId}/suggest-images`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setSuggestions(data.images ?? []);
    } catch (err) {
      setError('Could not load suggestions. Check your connection and try again.');
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Image suggestion error:',
        source: "session-image-picker",
        context: {
          error: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  const handlePick = (url: string) => {
    onChange(url);
    setShowGallery(false);
  };

  return (
    <div className="space-y-3">
      {/* URL input row */}
      <div className="flex gap-2">
        <input
          type="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none text-sm"
          placeholder="https://example.com/feature-image.jpg"
        />
        <button
          type="button"
          onClick={fetchSuggestions}
          disabled={!sessionId || loading}
          title={!sessionId ? 'Save the session first to get AI suggestions' : 'Get AI image suggestions'}
          className="flex items-center gap-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-2 text-white text-sm font-medium transition-colors shrink-0"
        >
          {loading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Sparkles className="size-4" />
          )}
          {loading ? 'Loading…' : 'Suggest'}
        </button>
      </div>

      {/* Preview of current value */}
      {value && (
        <div className="relative w-full rounded-lg overflow-hidden bg-gray-700 border border-gray-600" style={{ aspectRatio: '16/9' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value}
            alt="Feature image preview"
            className="w-full h-full object-cover"
            onError={(e) => {
              (e.target as HTMLImageElement).style.display = 'none';
            }}
          />
          <button
            type="button"
            onClick={() => onChange('')}
            className="absolute top-2 right-2 bg-black/60 hover:bg-black/80 rounded-full p-1 text-white transition-colors"
            aria-label="Remove image"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* AI suggestions gallery */}
      {showGallery && (
        <div className="rounded-lg border border-gray-600 bg-gray-750 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-300 flex items-center gap-1.5">
              <Sparkles className="size-3.5 text-purple-400" />
              AI-suggested images
            </span>
            <div className="flex items-center gap-2">
              {!loading && suggestions.length > 0 && (
                <button
                  type="button"
                  onClick={fetchSuggestions}
                  className="text-xs text-gray-400 hover:text-gray-200 flex items-center gap-1"
                >
                  <RefreshCw className="size-3" />
                  Refresh
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowGallery(false)}
                className="text-gray-400 hover:text-gray-200"
                aria-label="Close gallery"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>

          {error && (
            <p className="text-xs text-red-400">{error}</p>
          )}

          {loading && (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="size-6 text-purple-400 animate-spin" />
            </div>
          )}

          {!loading && suggestions.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {suggestions.map((img, i) => {
                const isSelected = value === img.url;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => handlePick(img.url)}
                    className={`relative rounded-lg overflow-hidden border-2 transition-all hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-purple-500 ${
                      isSelected ? 'border-purple-500' : 'border-transparent'
                    }`}
                    style={{ aspectRatio: '16/9' }}
                    aria-label={`Select image: ${img.alt}`}
                    aria-pressed={isSelected}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={img.url}
                      alt={img.alt}
                      className="w-full h-full object-cover"
                    />
                    {/* keyword label */}
                    <span className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[10px] px-1.5 py-0.5 truncate">
                      {img.keyword}
                    </span>
                    {isSelected && (
                      <span className="absolute top-1 right-1 bg-purple-500 rounded-full p-0.5">
                        <Check className="size-3 text-white" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {!loading && suggestions.length === 0 && !error && (
            <p className="text-xs text-gray-400 text-center py-3">No suggestions yet — click Suggest to fetch images.</p>
          )}
        </div>
      )}
    </div>
  );
}
