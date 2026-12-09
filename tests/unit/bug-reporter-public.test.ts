/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const nav = vi.hoisted(() => ({ pathname: '/' }));
const actions = vi.hoisted(() => ({
  submitBugReportAction: vi.fn(),
}));
const screenshot = vi.hoisted(() => ({
  onChange: null as null | ((url: string) => void),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/app/(admin)/organizer/bug-reports/actions', () => ({
  submitBugReportAction: actions.submitBugReportAction,
  exportBugReportsAction: vi.fn(),
  sendBugReportToGitHubAction: vi.fn(),
  updateBugReportStatusAction: vi.fn(),
}));

vi.mock('@/components/bug-report-screenshot-field', () => ({
  BugReportScreenshotField: (props: {
    value?: string;
    onChange: (url: string) => void;
  }) => {
    screenshot.onChange = props.onChange;
    return createElement(
      'button',
      {
        type: 'button',
        'data-testid': 'screenshot-field',
        'data-screenshot-url': props.value ?? '',
        onClick: () =>
          props.onChange('https://utfs.io/f/expired-session.png'),
      },
      'Attach screenshot',
    );
  },
}));

import { BugReporterInner } from '@/components/bug-reporter';
import { BugReportsClient } from '@/app/(admin)/organizer/bug-reports/bug-reports-client';
import * as bugReports from '@/lib/bug-reports';

const signedOut = { signedIn: false, loaded: true, name: '', email: '' };
const signedIn = {
  signedIn: true,
  loaded: true,
  name: 'Ada Lovelace',
  email: 'ada@example.com',
};

function openForm() {
  fireEvent.click(
    screen.getByRole('button', { name: /report a bug \/ feedback/i }),
  );
}

function fieldValue(label: string | RegExp): string {
  return (
    screen.getByLabelText(label) as
      | HTMLInputElement
      | HTMLTextAreaElement
      | HTMLSelectElement
  ).value;
}

function fillReport(input: {
  title: string;
  description: string;
  name: string;
  email: string;
  severity?: string;
}) {
  fireEvent.change(screen.getByLabelText(/Title/), {
    target: { value: input.title },
  });
  fireEvent.change(screen.getByLabelText(/Description/), {
    target: { value: input.description },
  });
  fireEvent.change(screen.getByLabelText('Your name'), {
    target: { value: input.name },
  });
  fireEvent.change(screen.getByLabelText(/^Email$/), {
    target: { value: input.email },
  });
  if (input.severity) {
    fireEvent.change(screen.getByLabelText(/Severity/), {
      target: { value: input.severity },
    });
  }
}

function expectEmptyPublicForm() {
  expect(fieldValue(/Title/)).toBe('');
  expect(fieldValue(/Description/)).toBe('');
  expect(fieldValue('Your name')).toBe('');
  expect(fieldValue(/^Email$/)).toBe('');
  expect(fieldValue(/Severity/)).toBe('');
  expect(
    screen.getByRole('button', { name: 'Bug report' }).getAttribute('aria-pressed'),
  ).toBe('true');
}

function closeAndReopen() {
  fireEvent.click(
    screen.getByRole('button', { name: /close bug report form/i }),
  );
  openForm();
}

function dialogText(): string {
  return screen.getByRole('dialog').textContent ?? '';
}

function setPageUrl(path: string) {
  window.history.pushState({}, '', path);
}

describe('BugReporter launcher (#2341)', () => {
  beforeEach(() => {
    nav.pathname = '/events/demo';
    setPageUrl('/events/demo');
    screenshot.onChange = null;
    document.cookie = 'cos-demo-session=; max-age=0; path=/';
    actions.submitBugReportAction.mockReset();
    actions.submitBugReportAction.mockResolvedValue({
      success: true,
      id: 'signed-in-report',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ success: true, id: 'anon-1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
  });

  it('renders the launcher for a signed-out visitor on a public page', () => {
    render(createElement(BugReporterInner, { auth: signedOut }));
    expect(
      screen.getByRole('button', { name: /report a bug \/ feedback/i }),
    ).toBeTruthy();
  });

  it('still renders on organizer paths because the root layout has no admin exclusion', () => {
    nav.pathname = '/organizer/bug-reports';
    render(createElement(BugReporterInner, { auth: signedOut }));
    expect(
      screen.getByRole('button', { name: /report a bug \/ feedback/i }),
    ).toBeTruthy();
  });

  it('hides screenshot upload and shows the follow-up consent note when signed out', () => {
    render(createElement(BugReporterInner, { auth: signedOut }));
    openForm();
    expect(screen.queryByTestId('screenshot-field')).toBeNull();
    expect(screen.getByText(/used only to follow up/i)).toBeTruthy();
  });

  it('posts an anonymous report to the public route and does not call the signed-in action', async () => {
    render(createElement(BugReporterInner, { auth: signedOut }));
    openForm();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Map pin is wrong' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'The venue map points at the parking lot.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    expect(actions.submitBugReportAction).not.toHaveBeenCalled();
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe('/api/public/bug-reports');
    expect(init).toMatchObject({ method: 'POST' });
    const body = JSON.parse(String(init && 'body' in init ? init.body : ''));
    expect(body.title).toBe('Map pin is wrong');
    expect(body.type).toBe('BUG');
    expect(body.screenshotUrl).toBeUndefined();
    expect(body.reporterClerkId).toBeUndefined();
    expect(body.website).toBe('');
  });

  it('keeps screenshot upload and the server action for a signed-in visitor', async () => {
    render(createElement(BugReporterInner, { auth: signedIn }));
    openForm();
    expect(screen.getByTestId('screenshot-field')).toBeTruthy();
    expect(screen.queryByText(/used only to follow up/i)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Signed-in bug' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'The filter drops the last session.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));
    await waitFor(() => {
      expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the server action for an active demo session', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    expect(screen.getByTestId('screenshot-field')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Demo bug' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'Demo session still files through the action.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));
    await waitFor(() => {
      expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries a signed-out forged demo cookie through the public route once', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Sign in or use demo mode to report a bug.',
      reason: 'unauthorized',
    });
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Stale demo cookie' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'The server rejected the demo session.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(
        screen.getByText('Thanks — your report was submitted.'),
      ).toBeTruthy();
    });
    expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe('/api/public/bug-reports');
    const body = JSON.parse(String(init && 'body' in init ? init.body : ''));
    expect(body.title).toBe('Stale demo cookie');
    expect(body.description).toBe('The server rejected the demo session.');
    expect(body.screenshotUrl).toBeUndefined();
    expect(body.website).toBe('');
    expect(
      screen.queryByText(/without the screenshot/i),
    ).toBeNull();
  });

  it('says the screenshot was dropped when an unauthorized retry had one attached', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Sign in or use demo mode to report a bug.',
      reason: 'unauthorized',
    });
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Lapsed demo with a shot' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'The session ended after the upload.' },
    });
    fireEvent.click(screen.getByTestId('screenshot-field'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Your report was submitted without the screenshot because your session expired. Reply with it if you can.',
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByText('Thanks — your report was submitted.')).toBeNull();
    expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    expect(actions.submitBugReportAction.mock.calls[0]?.[0]).toMatchObject({
      screenshotUrl: 'https://utfs.io/f/expired-session.png',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe('/api/public/bug-reports');
    const body = JSON.parse(String(init && 'body' in init ? init.body : ''));
    expect(body.screenshotUrl).toBeUndefined();
    expect(body.title).toBe('Lapsed demo with a shot');
  });

  it('shows a public 429 and does not call the public route again', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Sign in or use demo mode to report a bug.',
      reason: 'unauthorized',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'Too many requests. Try again in a minute.',
          }),
          {
            status: 429,
            headers: { 'content-type': 'application/json' },
          },
        ),
      ),
    );
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Rate limited' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'The public route is limited.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Too many requests. Try again in a minute.',
      );
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Thanks — your report was submitted.')).toBeNull();
  });

  it('does not call the public route when the signed-in action succeeds', async () => {
    let resolveAction!: (value: { success: true; id: string }) => void;
    actions.submitBugReportAction.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAction = resolve;
        }),
    );
    document.cookie = 'cos-demo-session=1; path=/';
    render(createElement(BugReporterInner, { auth: signedIn }));
    await act(async () => {});
    openForm();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Signed-in with a cookie' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'The action accepted the report.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));
    await waitFor(() => {
      expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();

    await act(async () => {
      resolveAction({ success: true, id: 'signed-in-report' });
    });
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Thanks — your report was submitted.',
      );
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not retry when the action returns a validation error', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Title must be 200 characters or fewer.',
    });
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Too long for the action' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'Validation must surface once.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Title must be 200 characters or fewer.',
      );
    });
    expect(actions.submitBugReportAction).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();

    closeAndReopen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fieldValue(/Title/)).toBe('Too long for the action');
    expect(fieldValue(/Description/)).toBe('Validation must surface once.');
  });

  it('clears anonymous contact after a successful public submit so reopening is empty', async () => {
    render(createElement(BugReporterInner, { auth: signedOut }));
    openForm();
    fillReport({
      title: 'Shared kiosk bug',
      description: 'The map pin sticks on the next visitor.',
      name: 'Visitor Pat',
      email: 'pat@shared.example',
      severity: 'HIGH',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Feedback / feature' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Thanks — your report was submitted.',
      );
    });
    expect(screen.getByRole('status').textContent).not.toContain('Visitor Pat');
    expect(screen.getByRole('status').textContent).not.toContain(
      'pat@shared.example',
    );
    expect(fieldValue('Your name')).toBe('');
    expect(fieldValue(/^Email$/)).toBe('');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(actions.submitBugReportAction).not.toHaveBeenCalled();

    closeAndReopen();
    expectEmptyPublicForm();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('clears contact after a stale-demo fallback succeeds on the public route', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Sign in or use demo mode to report a bug.',
      reason: 'unauthorized',
    });
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    fillReport({
      title: 'Stale cookie on a shared laptop',
      description: 'The demo cookie outlived the session.',
      name: 'Visitor Pat',
      email: 'pat@shared.example',
    });
    fireEvent.click(screen.getByTestId('screenshot-field'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Your report was submitted without the screenshot because your session expired. Reply with it if you can.',
      );
    });
    expect(screen.getByRole('status').textContent).not.toContain('Visitor Pat');
    expect(screen.getByRole('status').textContent).not.toContain(
      'pat@shared.example',
    );
    expect(fieldValue('Your name')).toBe('');
    expect(fieldValue(/^Email$/)).toBe('');
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String(
        vi.mocked(fetch).mock.calls[0]?.[1] &&
          'body' in (vi.mocked(fetch).mock.calls[0]?.[1] ?? {})
          ? (vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).body
          : '',
      ),
    );
    expect(body.reporterName).toBe('Visitor Pat');
    expect(body.reporterEmail).toBe('pat@shared.example');
    expect(body.screenshotUrl).toBeUndefined();

    closeAndReopen();
    expectEmptyPublicForm();
    expect(
      screen.getByTestId('screenshot-field').getAttribute('data-screenshot-url'),
    ).toBe('');
  });

  it.each([
    [429, 'Too many requests. Try again in a minute.'],
    [503, 'Bug reports are temporarily unavailable. Try again shortly.'],
  ])(
    'keeps entered values when the public route returns %s',
    async (status, message) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ error: message }), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );
      setPageUrl('/keep/this-page?token=keep-me');
      render(createElement(BugReporterInner, { auth: signedOut }));
      openForm();
      expect(dialogText()).not.toContain('keep-me');
      expect(dialogText()).toContain('/keep/this-page');
      fillReport({
        title: 'Keep this title',
        description: 'Keep this description.',
        name: 'Visitor Pat',
        email: 'pat@shared.example',
        severity: 'HIGH',
      });
      fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toBe(message);
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(actions.submitBugReportAction).not.toHaveBeenCalled();
      expect(screen.queryByRole('status')).toBeNull();
      expect(fieldValue(/Title/)).toBe('Keep this title');
      expect(fieldValue(/Description/)).toBe('Keep this description.');
      expect(fieldValue('Your name')).toBe('Visitor Pat');
      expect(fieldValue(/^Email$/)).toBe('pat@shared.example');
      expect(fieldValue(/Severity/)).toBe('HIGH');
      expect(screen.getByText('Page context')).toBeTruthy();
      expect(dialogText()).not.toContain('keep-me');
      expect(dialogText()).toContain('/keep/this-page');
      const body = JSON.parse(
        String(
          vi.mocked(fetch).mock.calls[0]?.[1] &&
            'body' in (vi.mocked(fetch).mock.calls[0]?.[1] ?? {})
            ? (vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).body
            : '',
        ),
      );
      expect(JSON.stringify(body.pageUrl)).not.toContain('keep-me');
      expect(JSON.stringify(body.pageContext)).not.toContain('keep-me');
      expect(body.pageUrl).toContain('/keep/this-page');
      expect(body.pageContext.pathname).toBe('/keep/this-page');

      setPageUrl('/keep/reopened?token=reopen-secret#reopen-fragment');
      closeAndReopen();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(fieldValue(/Title/)).toBe('Keep this title');
      expect(fieldValue(/Description/)).toBe('Keep this description.');
      expect(fieldValue('Your name')).toBe('Visitor Pat');
      expect(fieldValue(/^Email$/)).toBe('pat@shared.example');
      expect(fieldValue(/Severity/)).toBe('HIGH');
      expect(dialogText()).toContain('/keep/reopened');
      expect(dialogText()).not.toContain('reopen-secret');
      expect(dialogText()).not.toContain('reopen-fragment');
      expect(dialogText()).not.toContain('keep-me');
    },
  );

  it('hides the submitted page after an anonymous success and captures a fresh one on reopen', async () => {
    setPageUrl('/tickets/visitor-1?token=secret-visitor-1');
    render(createElement(BugReporterInner, { auth: signedOut }));
    openForm();
    expect(screen.getByText('Page context')).toBeTruthy();
    expect(dialogText()).not.toContain('secret-visitor-1');
    expect(dialogText()).toContain('/tickets/visitor-1');
    fillReport({
      title: 'Shared kiosk page',
      description: 'The success view still shows the last URL.',
      name: 'Visitor Pat',
      email: 'pat@shared.example',
      severity: 'HIGH',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Thanks — your report was submitted.',
      );
    });
    expect(screen.queryByText('Page context')).toBeNull();
    expect(dialogText()).not.toContain('secret-visitor-1');
    expect(dialogText()).not.toContain('/tickets/visitor-1');
    expect(dialogText()).not.toContain('Visitor Pat');
    expect(dialogText()).not.toContain('pat@shared.example');
    expectEmptyPublicForm();
    expect(fetch).toHaveBeenCalledTimes(1);

    setPageUrl('/schedule/next-visitor');
    closeAndReopen();
    expectEmptyPublicForm();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Page context')).toBeTruthy();
    expect(dialogText()).toContain('/schedule/next-visitor');
    expect(dialogText()).not.toContain('secret-visitor-1');
    expect(dialogText()).not.toContain('/tickets/visitor-1');
  });

  it('hides the submitted page after a stale-demo fallback and captures a fresh one on reopen', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Sign in or use demo mode to report a bug.',
      reason: 'unauthorized',
    });
    setPageUrl('/kiosk/visitor-2?token=secret-visitor-2');
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    expect(dialogText()).not.toContain('secret-visitor-2');
    expect(dialogText()).toContain('/kiosk/visitor-2');
    fillReport({
      title: 'Fallback still shows the page',
      description: 'The expired session left the URL on screen.',
      name: 'Visitor Pat',
      email: 'pat@shared.example',
    });
    fireEvent.click(screen.getByTestId('screenshot-field'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Your report was submitted without the screenshot because your session expired. Reply with it if you can.',
      );
    });
    expect(screen.queryByText('Page context')).toBeNull();
    expect(dialogText()).not.toContain('secret-visitor-2');
    expect(dialogText()).not.toContain('/kiosk/visitor-2');
    expect(dialogText()).not.toContain('Visitor Pat');
    expect(dialogText()).not.toContain('pat@shared.example');
    expectEmptyPublicForm();
    expect(fetch).toHaveBeenCalledTimes(1);

    setPageUrl('/lobby/next-visitor');
    closeAndReopen();
    expectEmptyPublicForm();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Page context')).toBeTruthy();
    expect(dialogText()).toContain('/lobby/next-visitor');
    expect(dialogText()).not.toContain('secret-visitor-2');
    expect(
      screen.getByTestId('screenshot-field').getAttribute('data-screenshot-url'),
    ).toBe('');
  });

  it('ignores a screenshot upload that completes after a public submit', async () => {
    document.cookie = 'cos-demo-session=1; path=/';
    actions.submitBugReportAction.mockResolvedValue({
      success: false,
      error: 'Sign in or use demo mode to report a bug.',
      reason: 'unauthorized',
    });
    setPageUrl('/kiosk/visitor-9?token=secret-visitor-9');
    render(createElement(BugReporterInner, { auth: signedOut }));
    await act(async () => {});
    openForm();
    expect(dialogText()).not.toContain('secret-visitor-9');
    fillReport({
      title: 'Upload finishes late',
      description: 'The screenshot callback must not restore the last visitor.',
      name: 'Visitor Pat',
      email: 'pat@shared.example',
    });
    const lateUpload = screenshot.onChange;
    expect(lateUpload).toEqual(expect.any(Function));
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Thanks — your report was submitted.',
      );
    });
    await act(async () => {});
    await act(async () => {
      lateUpload!('https://utfs.io/f/previous-visitor.png');
    });
    expect(
      screen.getByTestId('screenshot-field').getAttribute('data-screenshot-url'),
    ).toBe('');
    expect(screen.queryByText('Page context')).toBeNull();
    expect(dialogText()).not.toContain('secret-visitor-9');
    expect(dialogText()).not.toContain('previous-visitor');
    expect(dialogText()).not.toContain('secret-visitor-9');

    setPageUrl('/schedule/after-upload');
    closeAndReopen();
    expectEmptyPublicForm();
    expect(
      screen.getByTestId('screenshot-field').getAttribute('data-screenshot-url'),
    ).toBe('');
    expect(dialogText()).not.toContain('previous-visitor');
    expect(dialogText()).not.toContain('secret-visitor-9');
    expect(dialogText()).toContain('/schedule/after-upload');

    fillReport({
      title: 'New visitor title',
      description: 'New visitor description.',
      name: 'Next Visitor',
      email: 'next@shared.example',
    });
    await act(async () => {
      lateUpload!('https://utfs.io/f/previous-visitor.png');
    });
    expect(fieldValue(/Title/)).toBe('New visitor title');
    expect(fieldValue('Your name')).toBe('Next Visitor');
    expect(
      screen.getByTestId('screenshot-field').getAttribute('data-screenshot-url'),
    ).toBe('');
    expect(dialogText()).not.toContain('previous-visitor');
    expect(dialogText()).not.toContain('Visitor Pat');
  });

  it('strips the live location when no captured page URL exists', async () => {
    const capture = vi
      .spyOn(bugReports, 'capturePageContextClient')
      .mockReturnValue({
        pathname: '/captured-path',
        capturedAt: '2026-10-16T00:00:00.000Z',
      });
    setPageUrl('/fallback/page?token=fallback-secret#fallback-fragment');
    render(createElement(BugReporterInner, { auth: signedOut }));
    openForm();
    fillReport({
      title: 'Fallback address',
      description: 'No captured page URL was available.',
      name: 'Visitor Pat',
      email: 'pat@shared.example',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    const body = JSON.parse(
      String(
        vi.mocked(fetch).mock.calls[0]?.[1] &&
          'body' in (vi.mocked(fetch).mock.calls[0]?.[1] ?? {})
          ? (vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).body
          : '',
      ),
    );
    expect(JSON.stringify(body)).not.toContain('fallback-secret');
    expect(JSON.stringify(body)).not.toContain('fallback-fragment');
    expect(body.pageUrl).toContain('/fallback/page');
    expect(body.pageContext.pathname).toBe('/captured-path');
    expect(body.pageContext.pageUrl).toContain('/fallback/page');
    capture.mockRestore();
  });

  it('keeps a signed-in visitor prefill after submit, close, and reopen', async () => {
    render(createElement(BugReporterInner, { auth: signedIn }));
    openForm();
    expect(fieldValue('Your name')).toBe('Ada Lovelace');
    expect(fieldValue(/^Email$/)).toBe('ada@example.com');
    fireEvent.change(screen.getByLabelText(/Title/), {
      target: { value: 'Signed-in bug' },
    });
    fireEvent.change(screen.getByLabelText(/Description/), {
      target: { value: 'Prefill belongs to this account.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Thanks — your report was submitted.',
      );
    });
    expect(fieldValue('Your name')).toBe('Ada Lovelace');
    expect(fieldValue(/^Email$/)).toBe('ada@example.com');
    expect(fetch).not.toHaveBeenCalled();

    closeAndReopen();
    expect(fieldValue('Your name')).toBe('Ada Lovelace');
    expect(fieldValue(/^Email$/)).toBe('ada@example.com');
    expect(fieldValue(/Title/)).toBe('');
    expect(fieldValue(/Description/)).toBe('');
  });
});

describe('bug report triage escapes submitted text (#2341)', () => {
  it('renders title, description, and email as text', () => {
    const payload = '<img src=x onerror=alert(1)><script>alert(1)</script>';
    const { container } = render(
      createElement(BugReportsClient, {
        rows: [
          {
            id: 'row-1',
            title: payload,
            description: payload,
            status: 'OPEN',
            type: 'BUG',
            severity: null,
            pageUrl: payload,
            pageContext: null,
            screenshotUrl: null,
            reporterName: payload,
            reporterEmail: 'visitor@example.com',
            reporterClerkId: null,
            eventId: null,
            githubIssueUrl: null,
            createdAt: '2026-10-16T12:00:00.000Z',
            updatedAt: '2026-10-16T12:00:00.000Z',
          },
        ],
        initialStatus: 'ALL',
        githubConfigured: false,
      }),
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(payload);
    expect(container.innerHTML).toContain(
      '&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
    );
    expect(container.innerHTML).not.toContain('<script>alert(1)</script>');
    expect(container.innerHTML).not.toContain('<img src=x onerror=alert(1)>');
  });
});
