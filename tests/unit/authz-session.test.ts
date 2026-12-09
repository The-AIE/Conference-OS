/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clerkMocks = vi.hoisted(() => ({
  loaded: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('@clerk/backend', () => ({
  createClerkClient: vi.fn(),
}));

vi.mock('@clerk/testing/playwright', () => ({
  clerk: clerkMocks,
  clerkSetup: vi.fn(),
  setupClerkTestingToken: vi.fn(),
}));

import {
  clearBrowserSession,
  signInWithClerkUser,
} from '../e2e/helpers/authz-session';

describe('authz browser session cleanup', () => {
  beforeEach(() => {
    vi.stubEnv('CLERK_SECRET_KEY', 'configured-test-secret');
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'configured-test-public');
    clerkMocks.loaded.mockReset();
    clerkMocks.signIn.mockReset();
    clerkMocks.signOut.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('signs out the loaded Clerk client before clearing its cookies', async () => {
    const clearCookies = vi.fn();
    const page = {
      context: () => ({ clearCookies }),
      evaluate: vi.fn().mockResolvedValue(true),
      isClosed: () => false,
      url: () => 'http://localhost:3000/organizer',
      waitForFunction: vi.fn(),
    };

    await clearBrowserSession(page as never);

    expect(clerkMocks.loaded).toHaveBeenCalledWith({ page });
    expect(clerkMocks.signOut).toHaveBeenCalledWith({ page });
    expect(page.waitForFunction).toHaveBeenCalledTimes(1);
    expect(clearCookies).toHaveBeenCalledTimes(1);
    expect(clerkMocks.signOut.mock.invocationCallOrder[0]).toBeLessThan(
      clearCookies.mock.invocationCallOrder[0]!,
    );
  });

  it('still clears cookies when Clerk sign-out fails', async () => {
    const clearCookies = vi.fn();
    const signOutError = new Error('sign-out failed');
    clerkMocks.signOut.mockRejectedValueOnce(signOutError);
    const page = {
      context: () => ({ clearCookies }),
      evaluate: vi.fn().mockResolvedValue(true),
      isClosed: () => false,
      url: () => 'http://localhost:3000/organizer',
      waitForFunction: vi.fn(),
    };

    await expect(clearBrowserSession(page as never)).rejects.toBe(signOutError);
    expect(clearCookies).toHaveBeenCalledTimes(1);
  });

  it('signs out an existing Clerk session before signing in the requested persona', async () => {
    const page = {
      evaluate: vi.fn().mockResolvedValue(true),
      goto: vi.fn().mockResolvedValue({ headers: () => ({}) }),
      waitForFunction: vi.fn(),
    };

    await signInWithClerkUser(
      page as never,
      { email: 'persona@example.test' },
      '/organizer',
    );

    expect(clerkMocks.signOut).toHaveBeenCalledWith({ page });
    expect(clerkMocks.signIn).toHaveBeenCalledWith({
      page,
      emailAddress: 'persona@example.test',
    });
    expect(clerkMocks.signOut.mock.invocationCallOrder[0]).toBeLessThan(
      clerkMocks.signIn.mock.invocationCallOrder[0]!,
    );
  });
});
