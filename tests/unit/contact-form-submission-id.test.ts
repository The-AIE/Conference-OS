/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContactForm } from '@/components/contact-form';
import { render, screen } from '../helpers/component-render';

describe('ContactForm submission id (#1216)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('retains one UUID across a failed network attempt and its retry', async () => {
    const submissionId = '550e8400-e29b-41d4-a716-446655440000' as const;
    const randomUuid = vi
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValue(submissionId);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, saved: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(createElement(ContactForm));
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: 'Sponsor' },
    });
    const form = container.querySelector('form');
    expect(form).not.toBeNull();

    fireEvent.submit(form!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const button = screen.getByRole('button', {
        name: 'Send message',
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    fireEvent.submit(form!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const first = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const retry = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(first.submissionId).toBe(submissionId);
    expect(retry.submissionId).toBe(submissionId);
    expect(randomUuid).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Email', 'grace@example.com'],
    ['Reason', 'Speak'],
    ['Name', 'Grace Hopper'],
    ['Message', 'Updated message'],
  ])('replaces the UUID after the submitted %s changes', async (label, value) => {
    const firstSubmissionId =
      '550e8400-e29b-41d4-a716-446655440001' as const;
    const secondSubmissionId =
      '550e8400-e29b-41d4-a716-446655440002' as const;
    const randomUuid = vi
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce(firstSubmissionId)
      .mockReturnValueOnce(secondSubmissionId);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, saved: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(createElement(ContactForm));
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: 'Sponsor' },
    });
    const form = container.querySelector('form');
    expect(form).not.toBeNull();

    fireEvent.submit(form!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const button = screen.getByRole('button', {
        name: 'Send message',
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    fireEvent.change(screen.getByLabelText(new RegExp(label)), {
      target: { value },
    });
    fireEvent.submit(form!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const original = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const changed = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(original.submissionId).toBe(firstSubmissionId);
    expect(changed.submissionId).toBe(secondSubmissionId);
    expect(randomUuid).toHaveBeenCalledTimes(2);
  });

  it('reuses the UUID when a changed payload is restored before retry', async () => {
    const submissionId = '550e8400-e29b-41d4-a716-446655440003' as const;
    const randomUuid = vi
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValue(submissionId);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, saved: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(createElement(ContactForm));
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: 'Sponsor' },
    });
    const name = screen.getByLabelText(/Name/);
    const form = container.querySelector('form');
    expect(form).not.toBeNull();

    fireEvent.submit(form!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const button = screen.getByRole('button', {
        name: 'Send message',
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    fireEvent.change(name, { target: { value: 'Temporary edit' } });
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.submit(form!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const original = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const restored = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(original.submissionId).toBe(submissionId);
    expect(restored.submissionId).toBe(submissionId);
    expect(randomUuid).toHaveBeenCalledTimes(1);
  });

  it('accepts the honeypot fake-success response without a saved flag', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(createElement(ContactForm));
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: 'bot@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: 'General' },
    });
    fireEvent.change(container.querySelector('input[name="website"]')!, {
      target: { value: 'https://spam.example' },
    });

    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(
      { website: 'https://spam.example' },
    );
    expect((await screen.findByRole('status')).textContent).toContain(
      "Thanks — we'll be in touch.",
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
