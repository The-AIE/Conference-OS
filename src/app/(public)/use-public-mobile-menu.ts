/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export function usePublicMobileMenu(pathname: string, eventSlug: string) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Increment the session on every open so a reopened menu starts with collapsed groups.
  const [menuSession, setMenuSession] = useState(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLElement | null>(null);
  /**
   * Measure the panel when it opens, when the event slug changes while open, and on window resize or
   * scroll because the non-sticky parent bar changes its viewport position. Store that top position
   * plus the one-pixel border in a CSS variable for max-height without triggering React renders.
   */
  useLayoutEffect(() => {
    if (!sidebarOpen || !mobileMenuRef.current) return;
    const measure = () => {
      const panel = mobileMenuRef.current;
      if (!panel) return;
      const top = Math.ceil(Math.max(0, panel.getBoundingClientRect().top)) + 1;
      panel.style.setProperty('--events-menu-top', `${top}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [sidebarOpen, eventSlug]);
  // The panel is a <div> in some headers and the <nav> itself in another.
  const setMobileMenu = (panel: HTMLElement | null) => {
    mobileMenuRef.current = panel;
  };
  const menuResetKey = `${pathname}#${menuSession}`;
  const toggleMenu = () => {
    if (!sidebarOpen) setMenuSession((session) => session + 1);
    setSidebarOpen(!sidebarOpen);
  };
  const closeMenu = () => setSidebarOpen(false);
  // If no open group handles Escape, close the whole menu and return focus to its trigger.
  const onMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || !sidebarOpen) return;
    setSidebarOpen(false);
    menuButtonRef.current?.focus();
  };

  return { sidebarOpen, setSidebarOpen, menuButtonRef, setMobileMenu, menuResetKey, toggleMenu, closeMenu, onMenuKeyDown };
}
