/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * WCAG 2.1 AA automated source/DOM contracts for issue #103.
 *
 * These checks are NOT a WCAG AA certification. They guard regressions on
 * high-value defects automation can legitimately assert (skip links, labels,
 * dialog naming, live regions). Full AA still requires a human with AT —
 * see docs/runbooks/wcag-screen-reader-checklist.md.
 *
 * Covered by this file (auto-verifiable contracts):
 *   - Public layout ((public)/layout.tsx) skip link + main id
 *   - Organizer/admin shell (admin-layout-client.tsx) skip link + main id
 *   - Newsletter signup form label + status/alert regions
 *   - Chat widget dialog semantics + live region + button types
 *   - Demo discovery dialog naming
 *   - Push enable button contrast class (rocket-700, not rocket-500)
 *   - Event reviews filter chips: non-selected black text + gray-900 outline
 *
 * Covered elsewhere / manual-only:
 *   - Public event surfaces from a11y-batch-403-405 (public-a11y-batch.test.ts)
 *   - Full keyboard focus trap inside dialogs
 *   - Real VoiceOver/NVDA/JAWS announcement quality
 *   - Live axe against a running server (env-dependent; not required here)
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function source(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

// ─── Source contracts (no render) ─────────────────────────────────────

describe('WCAG AA automated audit — source contracts (#103)', () => {
  it('public layout has skip link to #main-content and main target with tabIndex', () => {
    // The homepage moved inside the (public) route group (#657), so the
    // skip link and main landmark it used to own are the layout's contract.
    // #1127: interactive chrome (including skip link / main) lives in the
    // client shell; the server layout only seeds brand + wraps children.
    const layout = source('src/app/(public)/public-layout-client.tsx');
    expect(layout).toMatch(/href=["']#main-content["']/);
    expect(layout).toMatch(/Skip to main content/);
    expect(layout).toMatch(/id=["']main-content["']/);
    expect(layout).toMatch(/tabIndex=\{-1\}/);
  });

  it('admin layout has skip link to #main-content and main target with tabIndex', () => {
    const layout = source('src/app/(admin)/admin-layout-client.tsx');
    expect(layout).toMatch(/href=["']#main-content["']/);
    expect(layout).toMatch(/Skip to main content/);
    expect(layout).toMatch(/id=["']main-content["']/);
    expect(layout).toMatch(/tabIndex=\{-1\}/);
  });

  it('newsletter form associates a label with the email input', () => {
    const form = source('src/components/newsletter-signup-form.tsx');
    // #720: ids are `${idPrefix}-email` so homepage + event heroes do not
    // collide; association is still label htmlFor ↔ input id.
    expect(form).toMatch(/htmlFor=\{`\$\{idPrefix\}-email`\}/);
    expect(form).toMatch(/id=\{`\$\{idPrefix\}-email`\}/);
    expect(form).toMatch(/role=["']status["']/);
    expect(form).toMatch(/role=["']alert["']/);
  });

  it('chat widget declares dialog semantics, live region, and button types', () => {
    const chat = source(
      'src/app/(public)/events/[eventSlug]/components/chat-widget.tsx'
    );
    expect(chat).toMatch(/role=["']dialog["']/);
    expect(chat).toMatch(/aria-modal=["']true["']/);
    expect(chat).toMatch(/aria-labelledby=\{titleId\}|aria-labelledby=\{/);
    expect(chat).toMatch(/aria-live=["']polite["']/);
    expect(chat).toMatch(/role=["']status["']/);
    expect(chat).toMatch(/type=["']button["']/);
    expect(chat).toMatch(/aria-hidden=["']true["']/);
    expect(chat).toMatch(/Escape/);
  });

  it('demo discovery is a named modal dialog with decorative close icon', () => {
    const demo = source('src/components/demo-discovery.tsx');
    expect(demo).toMatch(/role=["']dialog["']/);
    expect(demo).toMatch(/aria-modal=["']true["']/);
    expect(demo).toMatch(/aria-labelledby=["']demo-discovery-title["']/);
    expect(demo).toMatch(/id=["']demo-discovery-title["']/);
    expect(demo).toMatch(/<X[^>]*aria-hidden=["']true["']/);
  });

  it('push enable button uses rocket-700 for AA contrast with white text', () => {
    // rocket-500 (#ec7723) on white text is ~2.9:1 — fails WCAG AA.
    // rocket-700 (#b74917) is ~5.3:1 — passes normal text AA.
    const btn = source('src/components/push-enable-button.tsx');
    expect(btn).toMatch(/bg-rocket-700/);
    expect(btn).not.toMatch(/bg-rocket-500/);
  });

  it('event reviews filter chips use black text + gray-900 outline when not selected (#733)', () => {
    // Non-selected chips previously used only bg-background (no text/border color),
    // which failed to read clearly on the light organizer surface. text-black on
    // white is 21:1; border-gray-900 gives a visible control outline.
    const client = source(
      'src/app/(admin)/organizer/events/[slug]/reviews/reviews-client.tsx'
    );
    expect(client).toMatch(/text-black border-gray-900/);
    expect(client).toMatch(/bg-primary text-primary-foreground border-primary/);
  });

  it('bug reporter keeps dialog naming and Escape-to-close', () => {
    const bug = source('src/components/bug-reporter.tsx');
    expect(bug).toMatch(/role=["']dialog["']/);
    expect(bug).toMatch(/aria-modal=["']true["']/);
    expect(bug).toMatch(/aria-labelledby=\{titleId\}/);
    expect(bug).toMatch(/Escape/);
  });
});

// ─── DOM contracts (jsdom render) ─────────────────────────────────────

vi.mock('next/navigation', () => ({
  usePathname: () => '/organizer/events',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/components/clerk-provider-wrapper', () => ({
  ConditionalUserButton: () => createElement('div', { 'data-testid': 'user-button' }),
}));

vi.mock('@/components/contextual-help-panel', () => ({
  ContextualHelpPanel: () => null,
}));

vi.mock('@/components/search-form', () => ({
  SearchForm: () => createElement('div', { 'data-testid': 'search-form' }),
}));

vi.mock('lucide-react', () => ({
  Activity: (props: object) => createElement('svg', props),
  BookOpen: (props: object) => createElement('svg', props),
  Bug: (props: object) => createElement('svg', props),
  Calendar: (props: object) => createElement('svg', props),
  MapPin: (props: object) => createElement('svg', props),
  Menu: (props: object) => createElement('svg', props),
  MessageCircle: (props: object) => createElement('svg', props),
  Send: (props: object) => createElement('svg', props),
  Settings: (props: object) => createElement('svg', props),
  X: (props: object) => createElement('svg', props),
  ArrowRight: (props: object) => createElement('svg', props),
  CheckCircle: (props: object) => createElement('svg', props),
  Loader2: (props: object) => createElement('svg', props),
  AlertCircle: (props: object) => createElement('svg', props),
}));

import AdminLayout from '../../src/app/(admin)/admin-layout-client';
import { ChatWidget } from '../../src/app/(public)/events/[eventSlug]/components/chat-widget';
import { NewsletterSignupForm } from '../../src/components/newsletter-signup-form';

describe('WCAG AA automated audit — DOM contracts (#103)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('admin layout renders skip link targeting main#main-content', async () => {
    await act(async () => {
      root.render(
        createElement(AdminLayout, null, createElement('p', null, 'Admin body'))
      );
    });

    const skip = container.querySelector<HTMLAnchorElement>(
      'a[href="#main-content"]'
    );
    expect(skip).not.toBeNull();
    expect(skip?.textContent).toMatch(/skip to main content/i);

    const main = container.querySelector('#main-content');
    expect(main?.tagName).toBe('MAIN');
    expect(main?.getAttribute('tabindex')).toBe('-1');
  });

  it('newsletter form exposes a programmatically associated email name', async () => {
    await act(async () => {
      root.render(createElement(NewsletterSignupForm));
    });

    const input = container.querySelector<HTMLInputElement>('#newsletter-email');
    expect(input).not.toBeNull();
    expect(input?.type).toBe('email');

    const label = container.querySelector<HTMLLabelElement>(
      'label[for="newsletter-email"]'
    );
    expect(label).not.toBeNull();
    expect(label?.textContent).toMatch(/email/i);
  });

  it('chat widget opens as a named dialog with polite live region', async () => {
    await act(async () => {
      root.render(
        createElement(ChatWidget, {
          eventSlug: 'demo-event',
          agentName: 'Support Bot',
          agentGreeting: 'Hello there',
        })
      );
    });

    const openBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open chat with Support Bot"]'
    );
    expect(openBtn).not.toBeNull();
    expect(openBtn?.type).toBe('button');

    await act(async () => {
      openBtn?.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy();

    const labelled = dialog?.getAttribute('aria-labelledby');
    if (labelled) {
      const title = document.getElementById(labelled);
      expect(title?.textContent).toMatch(/Support Bot/);
    }

    const live = container.querySelector('[role="status"][aria-live="polite"]');
    expect(live).not.toBeNull();

    const closeBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Close chat"]'
    );
    expect(closeBtn).not.toBeNull();
    expect(closeBtn?.type).toBe('button');
  });
});

describe('WCAG AA automated audit — coverage inventory (#103)', () => {
  it('documents auto-covered vs manual-only routes for maintainers', () => {
    // This is an intentional living inventory, not a runtime check of pages.
    const autoCovered = [
      'GET / (homepage source contracts; skip/main owned by (public) layout)',
      'organizer shell (admin-layout-client skip/main)',
      'NewsletterSignupForm (label + status/alert)',
      'ChatWidget on event public pages (dialog + live region)',
      'DemoDiscovery modal naming',
      'PushEnableButton contrast class',
      'BugReporter Escape + dialog naming (source)',
      'public-a11y-batch surfaces (separate test file, PR #414)',
    ];
    const manualOnly = [
      'Full keyboard focus trap in chat/bug/demo dialogs',
      'VoiceOver/NVDA/JAWS announcement of chat messages',
      'Event registration / CFP / scholarship form error announcement with real AT',
      'Organizer check-in offline/online flow with AT',
      'FAQ details/summary expanded state with AT',
      'Live axe-core crawl of authenticated organizer routes',
    ];
    expect(autoCovered.length).toBeGreaterThan(5);
    expect(manualOnly.length).toBeGreaterThan(3);
  });
});
