'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { CircleHelp } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  fieldHelpDescribedById,
  getFieldHelp,
  getFieldHelpLearnMoreHref,
} from '@/lib/field-help';
import { requestOpenContextualHelp } from '@/lib/contextual-help';

export interface FieldHelpProps {
  /** Registry key (`form.field`), e.g. `event-settings.name`. */
  fieldKey: string;
  /** Human label used in the control's accessible name. */
  label?: string;
  className?: string;
  /**
   * Optional hint override. When set, used instead of (or without) the static
   * FIELD_HELP registry — for catalog-sourced copy such as karma activities
   * where points must match the DB and cannot drift from a hardcoded registry.
   */
  hint?: string;
}

/**
 * Compact "?" affordance next to a field label. Reveals a short hint on
 * focus, hover, or click (not hover-only). A stable description element is
 * always in the DOM so callers can wire
 * `aria-describedby={fieldHelpDescribedById(fieldKey)}` on the control.
 * Esc dismisses; "Learn more" deep-links into the central manual
 * (`/help/{guide}#{section}`) and opens the contextual help panel when
 * `learnMoreKey` is set.
 */
export function FieldHelp({
  fieldKey,
  label,
  className,
  hint: hintOverride,
}: FieldHelpProps) {
  const entry = getFieldHelp(fieldKey);
  const hintText = (hintOverride?.trim() || entry?.hint || '').trim();
  const hintId = fieldHelpDescribedById(fieldKey);
  const reactId = useId();
  const panelId = `${hintId}-panel-${reactId}`;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Focus opens the popover; the synthetic click that follows focus must not
  // immediately toggle it closed again.
  const ignoreNextClickRef = useRef(false);

  const clearHoverClose = useCallback(() => {
    if (hoverCloseTimer.current) {
      clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearHoverClose();
    ignoreNextClickRef.current = false;
    setOpen(false);
  }, [clearHoverClose]);

  const openHelp = useCallback(() => {
    clearHoverClose();
    setOpen(true);
  }, [clearHoverClose]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        triggerRef.current?.focus();
      }
    };

    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (target && rootRef.current && !rootRef.current.contains(target)) {
        close();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, close]);

  useEffect(() => () => clearHoverClose(), [clearHoverClose]);

  // Need either a registry entry or an explicit catalog-sourced hint.
  if (!hintText) return null;

  const accessibleName = label
    ? `Help for ${label}`
    : `Help for ${fieldKey.split('.').pop() ?? fieldKey}`;

  const handleTriggerClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (ignoreNextClickRef.current) {
      ignoreNextClickRef.current = false;
      return;
    }
    setOpen((current) => !current);
  };

  const handleTriggerFocus = () => {
    ignoreNextClickRef.current = true;
    openHelp();
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    }
  };

  const learnMoreHref = entry ? getFieldHelpLearnMoreHref(fieldKey) : null;

  const handleLearnMore = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!entry?.learnMoreKey) return;
    // Keep the form context: open the panel in-place. The real href remains a
    // manual deep-link for open-in-new-tab, middle-click, and no-JS.
    event.preventDefault();
    requestOpenContextualHelp(entry.learnMoreKey);
    close();
  };

  const scheduleHoverClose = () => {
    clearHoverClose();
    hoverCloseTimer.current = setTimeout(() => {
      // Keep open if focus is still inside the control (keyboard users).
      if (rootRef.current?.contains(document.activeElement)) return;
      setOpen(false);
    }, 120);
  };

  return (
    <span
      ref={rootRef}
      className={['relative inline-flex shrink-0 align-middle', className]
        .filter(Boolean)
        .join(' ')}
      data-field-help={fieldKey}
      onMouseEnter={openHelp}
      onMouseLeave={scheduleHoverClose}
    >
      <button
        ref={triggerRef}
        type="button"
        className="inline-flex size-6 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-white/10 hover:text-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        aria-label={accessibleName}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-describedby={hintId}
        onClick={handleTriggerClick}
        onFocus={handleTriggerFocus}
        onKeyDown={handleTriggerKeyDown}
      >
        <CircleHelp className="size-3.5" aria-hidden="true" />
      </button>

      {/* Stable field description for aria-describedby (text only, always present). */}
      <span id={hintId} className="sr-only">
        {hintText}
      </span>

      {open ? (
        <span
          id={panelId}
          role="tooltip"
          data-state="open"
          className="absolute left-0 top-full z-40 mt-1 w-64 rounded-md border border-gray-600 bg-gray-900 p-3 text-left text-xs leading-relaxed text-gray-200 shadow-lg"
        >
          <span>{hintText}</span>
          {learnMoreHref ? (
            <span className="mt-2 block">
              <a
                href={learnMoreHref}
                className="text-xs font-semibold text-blue-400 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                onClick={handleLearnMore}
              >
                Learn more
              </a>
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

export { fieldHelpDescribedById, getFieldHelp };
