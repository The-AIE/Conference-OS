'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useLayoutEffect, useRef, useCallback, useMemo, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export function usePublicMobileMenu(pathname: string, eventSlug: string) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Increment the session on every open so a reopened menu starts with collapsed groups.
  const [menuSession, setMenuSession] = useState(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLElement | null>(null);
  // Measure viewport space without rerendering on scroll or resize.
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
  const setMobileMenu = useCallback((panel: HTMLElement | null) => {
    mobileMenuRef.current = panel;
  }, []);
  const menuResetKey = `${pathname}#${menuSession}`;
  const toggleMenu = useCallback(() => {
    if (!sidebarOpen) setMenuSession((session) => session + 1);
    setSidebarOpen(!sidebarOpen);
  }, [sidebarOpen]);
  const closeMenu = useCallback(() => setSidebarOpen(false), []);
  // If no open group handles Escape, close the whole menu and return focus to its trigger.
  const onMenuKeyDown = useCallback((event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || !sidebarOpen) return;
    setSidebarOpen(false);
    menuButtonRef.current?.focus();
  }, [sidebarOpen]);

  return useMemo(() => ({
    sidebarOpen,
    menuButtonRef,
    setMobileMenu,
    menuResetKey,
    toggleMenu,
    closeMenu,
    onMenuKeyDown,
  }), [sidebarOpen, setMobileMenu, menuResetKey, toggleMenu, closeMenu, onMenuKeyDown]);
}
