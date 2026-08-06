'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Eye, Loader2 } from 'lucide-react';
import { setDemoSessionClient } from '@/lib/demo-mode';

/**
 * Explicit click-through that sets the UI-only demo session cookie (#1068),
 * then navigates to the original organizer deep link. Full page navigation
 * so middleware and server gates see the new cookie.
 */
export default function DemoPreviewInterstitialClient({
  eventSlug,
  eventName,
  nextPath,
}: {
  eventSlug: string;
  eventName: string;
  nextPath: string;
}) {
  const [pending, setPending] = useState(false);

  const continueToDemo = () => {
    setPending(true);
    setDemoSessionClient(eventSlug);
    // Hard navigation so the next request includes Set-Cookie from the client
    // (document.cookie) before middleware re-evaluates the organizer path.
    window.location.assign(nextPath);
  };

  return (
    <div className="mt-8 space-y-3">
      <button
        type="button"
        onClick={continueToDemo}
        disabled={pending}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-3 text-sm font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-60"
      >
        {pending ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
        ) : (
          <Eye className="h-4 w-4" aria-hidden={true} />
        )}
        Continue to read-only demo
      </button>
      <p className="text-center text-xs text-gray-500">
        Opens the organizer tools for <span className="text-gray-300">{eventName}</span>{' '}
        (sample data only).
      </p>
    </div>
  );
}
