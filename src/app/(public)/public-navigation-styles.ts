/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { VisualTemplateId } from '@/lib/visual-templates';

// Parent links keep their white-bar palette across event templates.
export const parentBarFocusClass =
  'focus-visible:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-700';
export const parentBarLinkClass = (active: boolean) =>
  `public-parent-link inline-flex min-h-11 shrink-0 items-center rounded-md px-2 py-2 text-[0.8125rem] whitespace-nowrap transition-colors ${parentBarFocusClass} ${
    active ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
  }`;
export const parentBarPanelLinkClass = (active: boolean) =>
  `flex min-h-11 items-center rounded-md px-3 py-2 text-[0.8125rem] transition-colors ${parentBarFocusClass} ${
    active ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
  }`;
export const parentBarPanelClass =
  'fixed z-50 w-max min-w-[13rem] max-w-[calc(100vw-1rem)] rounded-md border border-slate-200 bg-white p-1 wrap-anywhere shadow-lg';

export const mobileMenuScrollClass =
  'overflow-x-hidden overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

export function linkTone(template: VisualTemplateId, active: boolean): string {
  return template === 'broadside'
    ? active
      ? 'text-stone-900 underline underline-offset-[0.35em]'
      : 'text-stone-600 hover:text-stone-900'
    : active
      ? 'rounded-md bg-white/10 text-white'
      : 'rounded-md text-gray-300 hover:bg-white/10 hover:text-white';
}

export function publicNavigationStyles(template: VisualTemplateId) {
  const isBroadside = template === 'broadside';
  const navLinkClass = (active: boolean) =>
    `vt-nav-link shrink-0 px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${linkTone(template, active)} ${isBroadside && active ? 'decoration-stone-900' : ''}`;
  const mobileNavLinkClass = (active: boolean) =>
    `vt-nav-link flex min-h-11 items-center px-3 py-2 text-sm font-medium wrap-anywhere transition-colors ${linkTone(template, active)}`;
  const registerCtaClass = isBroadside
    ? 'vt-register-cta shrink-0 rounded-sm bg-nebula-700 px-3 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-nebula-800'
    : 'vt-register-cta shrink-0 rounded-full bg-[#0055FF] px-3 py-2 text-sm font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#0044CC]';
  const mobileRegisterCtaClass = isBroadside
    ? 'vt-register-cta mt-2 flex min-h-11 items-center justify-center rounded-sm bg-nebula-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-nebula-800'
    : 'vt-register-cta mt-2 flex min-h-11 items-center justify-center rounded-full bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC]';

  return { isBroadside, navLinkClass, mobileNavLinkClass, registerCtaClass, mobileRegisterCtaClass };
}
