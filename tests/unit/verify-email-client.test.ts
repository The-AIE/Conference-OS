/** @vitest-environment jsdom
 * Copyright (c) 2027 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import VerifyEmailClient from '@/app/(public)/events/[eventSlug]/verify/email/verify-email-client';

const verify = vi.hoisted(() => vi.fn());
vi.mock('@/app/(public)/events/[eventSlug]/verify/actions', () => ({
  verifyEmailTokenAction: verify,
}));

function openLink(token: string | null) {
  return render(createElement(StrictMode, null, createElement(VerifyEmailClient, {
    eventSlug: 'conference', eventName: 'Conference', eventExists: true, token,
  })));
}

describe('email verification in Strict Mode', () => {
  beforeEach(() => { verify.mockReset(); });

  it('submits once and keeps the successful result through effect replay', async () => {
    verify.mockResolvedValueOnce({
      outcome: 'ok', message: 'Confirmed.', confirmationUrl: '/confirmation',
    }).mockResolvedValue({ outcome: 'reused', message: 'Link already used.' });

    const page = openLink('fixture');
    await screen.findByText(/Confirmed\.|Link already used\./);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith({ eventSlug: 'conference', token: 'fixture' });
    expect(screen.getByRole('heading').textContent).toBe('Email verified');
    expect(screen.getByRole('link', { name: 'Back to confirmation' }).getAttribute('href')).toBe('/confirmation');

    // A separate visit still needs a fresh decision from the server.
    page.unmount();
    openLink('fixture');
    await screen.findByText('Link already used.');
    expect(verify).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('link', { name: 'Back to confirmation' })).toBeNull();
  });

  it('never submits a missing token', () => {
    openLink(null);
    expect(screen.getByRole('alert').textContent).toContain('This verification link is invalid.');
    expect(verify).not.toHaveBeenCalled();
  });

  it('reports a failed request without an automatic second attempt', async () => {
    verify.mockRejectedValue(new Error('Unavailable'));
    openLink('fixture');
    expect((await screen.findByRole('alert')).textContent).toContain('Something went wrong');
    expect(verify).toHaveBeenCalledTimes(1);
  });
});
