'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  createContext,
  useContext,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Eye } from 'lucide-react';

const DemoReadOnlyContext = createContext(false);

export function useDemoReadOnly(): boolean {
  return useContext(DemoReadOnlyContext);
}

export function DemoReadOnlyProvider({
  readOnly,
  children,
}: {
  readOnly: boolean;
  children: ReactNode;
}) {
  return (
    <DemoReadOnlyContext.Provider value={readOnly}>
      {children}
    </DemoReadOnlyContext.Provider>
  );
}

/** Compact indicator shown on organizer pages in demo read-only mode. */
export function DemoReadOnlyBanner() {
  const readOnly = useDemoReadOnly();
  if (!readOnly) return null;
  return (
    <div
      role="status"
      className="mb-4 flex items-center gap-2 rounded-lg border border-yellow-500/30 bg-yellow-900/20 px-3 py-2 text-sm text-yellow-100"
    >
      <Eye className="h-4 w-4 shrink-0 text-yellow-400" aria-hidden={true} />
      <span>
        <strong className="font-semibold">Demo — read only</strong>
        <span className="text-yellow-100/70">
          {' '}
          · Viewing organizer data. Sign in as an admin to make changes.
        </span>
      </span>
    </div>
  );
}

/**
 * Hides children when the organizer surface is in demo read-only mode.
 * Use around create/edit/delete/save/send controls.
 */
export function HideWhenReadOnly({ children }: { children: ReactNode }) {
  const readOnly = useDemoReadOnly();
  if (readOnly) return null;
  return <>{children}</>;
}

/**
 * Content wrapper for demo read-only: blocks form submits and primary
 * mutation button clicks while leaving navigation and expand/collapse UI
 * usable. Server actions remain admin-gated independently.
 */
export function DemoReadOnlyContent({ children }: { children: ReactNode }) {
  const readOnly = useDemoReadOnly();

  if (!readOnly) {
    return <>{children}</>;
  }

  const blockSubmit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const blockMutationClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const control = target.closest(
      'button, input[type="submit"], input[type="button"], [role="button"]'
    );
    if (!control) return;
    if (control.hasAttribute('data-allow-in-demo')) return;
    // Allow pure navigation chrome / disclosure toggles without type=submit.
    if (
      control instanceof HTMLButtonElement &&
      control.type === 'button' &&
      (control.getAttribute('aria-expanded') !== null ||
        control.getAttribute('aria-controls') !== null ||
        control.dataset.allowInDemo !== undefined)
    ) {
      return;
    }
    // Block submit-like controls and buttons that look like mutations.
    const label = (
      control.getAttribute('aria-label') ||
      control.textContent ||
      ''
    ).toLowerCase();
    const isSubmit =
      (control instanceof HTMLButtonElement && control.type === 'submit') ||
      (control instanceof HTMLInputElement &&
        (control.type === 'submit' || control.type === 'button'));
    const looksLikeMutation =
      /\b(save|create|add|edit|delete|remove|send|publish|sync|import|export|invite|update|submit|confirm|apply|refund|check.?in|duplicate|archive|enable|disable|revoke|resend)\b/.test(
        label
      );
    if (isSubmit || looksLikeMutation) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <div
      data-demo-readonly="true"
      onSubmitCapture={blockSubmit}
      onClickCapture={blockMutationClick}
    >
      {children}
    </div>
  );
}
