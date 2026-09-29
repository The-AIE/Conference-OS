/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeroSaveTheDateForm } from '@/components/homepage/hero-save-the-date-form';
import { eventCalendarLinks } from '@/lib/event-calendar';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';
import { render, screen } from '../helpers/component-render';

const LINKS = eventCalendarLinks(
  {
    slug: 'all-things-ai-2027',
    name: 'All Things AI 2027',
    description: 'Operators.',
    startDate: new Date('2027-04-18T16:00:00.000Z'),
    endDate: new Date('2027-04-21T16:00:00.000Z'),
    timezone: 'America/New_York',
    status: 'PUBLISHED',
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    venue: { name: 'Raleigh Convention Center', city: 'Raleigh' },
  },
  resolvePublicAppOrigin(),
);

function renderForm() {
  return render(
    createElement(HeroSaveTheDateForm, {
      eventSlug: 'all-things-ai-2027',
      eventName: 'All Things AI 2027',
      links: LINKS,
      buttonClassName: 'bg-[#b93700]',
    }),
  );
}

function postedBody(fetchMock: ReturnType<typeof vi.fn>) {
  return JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
    email: string;
    website: string;
    kind: string;
  };
}

describe('HeroSaveTheDateForm (#2104)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('posts the trimmed email, the honeypot value it read, and kind save_the_date', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderForm();
    const website = container.querySelector('#hero-save-the-date-website');
    expect(website).toBeInstanceOf(HTMLInputElement);
    (website as HTMLInputElement).value = ' https://spam.example ';
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: '  Ada@Example.com  ' } });
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/events/all-things-ai-2027/notify');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(postedBody(fetchMock)).toEqual({
      email: 'Ada@Example.com',
      website: ' https://spam.example ',
      kind: 'save_the_date',
    });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe("You're on the list."));
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(screen.queryByText(/No spam/)).toBeNull();
    expect(screen.getByRole('link', { name: /Apple \/ iCal/ }).getAttribute('href')).toBe(LINKS.icsHref);
    expect(screen.getByRole('link', { name: /Google Calendar/ }).getAttribute('href')).toBe(LINKS.google);
  });

  it('shows the server error and keeps the input', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Too many requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderForm();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Too many requests'));
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('link', { name: /Apple \/ iCal/ })).toBeTruthy();
  });

  it('does not post an invalid email and explains it inline', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderForm();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } });
    fireEvent.submit(container.querySelector('form')!);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid email address.');
    expect(screen.getByLabelText('Email')).toBeTruthy();
  });

  it('does not post an empty email', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderForm();
    fireEvent.submit(container.querySelector('form')!);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Enter your email address.');
  });

  it('shows a network failure without leaving the form', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderForm();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Failed to submit. Please try again.'),
    );
    expect(screen.getByLabelText('Email')).toBeTruthy();
  });
});

describe('HeroSaveTheDateForm before hydration (#2110 r1)', () => {
  it('ships a POST form with the submit disabled, so a pre-hydration submit cannot put the email in a URL', () => {
    const html = renderToStaticMarkup(
      createElement(HeroSaveTheDateForm, {
        eventSlug: 'all-things-ai-2027',
        eventName: 'All Things AI 2027',
        links: LINKS,
        buttonClassName: 'bg-[#b93700]',
      }),
    );
    expect(html).toMatch(/<form[^>]*method="post"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it('enables the submit once hydrated', async () => {
    renderForm();
    const button = screen.getByRole('button', { name: /save the date/i }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
  });
});
