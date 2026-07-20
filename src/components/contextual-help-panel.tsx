'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CircleHelp, ExternalLink, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { HelpDocument } from '@/components/help-document';
import { getContextualHelp } from '@/lib/contextual-help';

interface HelpApiResponse {
  help?: {
    content?: string;
  };
}

export function ContextualHelpPanel() {
  const pathname = usePathname();
  return <RouteContextualHelpPanel key={pathname} pathname={pathname} />;
}

function RouteContextualHelpPanel({ pathname }: { pathname: string }) {
  const help = getContextualHelp(pathname);
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => requestRef.current?.abort();
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    requestRef.current?.abort();

    if (!nextOpen || !help) {
      setOpen(false);
      return;
    }

    const controller = new AbortController();
    requestRef.current = controller;
    setOpen(true);
    setLoading(true);
    setContent(null);
    setError(null);

    fetch(`/api/docs?feature=${encodeURIComponent(help.feature)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Help content is unavailable.');
        return (await response.json()) as HelpApiResponse;
      })
      .then((result) => {
        const markdown = result.help?.content;
        if (!markdown) throw new Error('This help section is unavailable.');
        setContent(markdown);
      })
      .catch((fetchError: unknown) => {
        if (fetchError instanceof DOMException && fetchError.name === 'AbortError') return;
        setError(fetchError instanceof Error ? fetchError.message : 'Help content is unavailable.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  };

  if (!help) return null;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-gray-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          aria-label={`Open ${help.title.toLowerCase()}`}
          title={help.title}
        >
          <CircleHelp className="size-5" aria-hidden="true" />
        </button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay
          data-contextual-help-overlay=""
          className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 motion-reduce:animate-none"
        />
        <Dialog.Content className="dark fixed inset-y-0 right-0 z-[60] flex w-full max-w-md flex-col border-l border-gray-700 bg-gray-950 text-gray-100 shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right motion-reduce:animate-none motion-reduce:transition-none">
          <header className="flex items-center justify-between gap-4 border-b border-gray-700 px-5 py-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Contextual help
              </p>
              <Dialog.Title className="font-heading text-lg font-semibold">
                {help.title}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                Version-matched guidance for the current ConferenceOS feature.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-gray-400 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                aria-label="Close contextual help"
              >
                <X className="size-5" aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          <div
            className="flex-1 overflow-y-auto px-5 py-6"
            aria-busy={loading}
          >
            {loading && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading help…
              </p>
            )}
            {error && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm"
              >
                {error}
              </div>
            )}
            {content && <HelpDocument content={content} />}
          </div>

          <footer className="border-t border-border px-5 py-4">
            <Link
              href={`/help/${help.guide}#${help.section}`}
              className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary hover:underline"
            >
              Open the full guide
              <ExternalLink className="size-4" aria-hidden="true" />
            </Link>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
