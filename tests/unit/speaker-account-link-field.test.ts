/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001 round 2: after Link or Unlink in the session modal, closing and
 * reopening the modal without saving shows the real link state, and Unlink
 * stays enabled for a session that was just linked.
 */

import { createElement, useState } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const actions = vi.hoisted(() => ({
  link: vi.fn(),
  unlink: vi.fn(),
}));

vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/actions', () => ({
  linkSessionSpeakerAccount: actions.link,
  unlinkSessionSpeakerAccount: actions.unlink,
}));

const { default: SpeakerAccountLinkField } = await import(
  '@/app/(admin)/organizer/events/[slug]/schedule/components/speaker-account-link-field'
);
const { modalSpeakerAccountId, withSpeakerAccountLink } = await import(
  '@/app/(admin)/organizer/events/[slug]/schedule/speaker-link-state'
);

type SessionState = { id: string; title: string; speakerClerkUserId: string | null };

/** The builder's shape: sessions in state, a modal that unmounts on close. */
function ScheduleHarness() {
  const [sessions, setSessions] = useState<SessionState[]>([
    { id: 'sess_1', title: 'Ada talk', speakerClerkUserId: null },
  ]);
  const [open, setOpen] = useState(true);
  const session = sessions[0]!;
  return createElement(
    'div',
    null,
    createElement(
      'button',
      { type: 'button', onClick: () => setOpen((value) => !value) },
      open ? 'Close modal' : 'Open modal',
    ),
    open
      ? createElement(SpeakerAccountLinkField, {
          sessionId: session.id,
          expectedSpeakerName: 'Ada Lovelace',
          linkedAccountId: session.speakerClerkUserId,
          onLinkedChange: (sessionId: string, clerkUserId: string | null) =>
            setSessions((prev) =>
              prev.map((row) => withSpeakerAccountLink(row, sessionId, clerkUserId)),
            ),
        })
      : null,
  );
}

const unlinkButton = () =>
  screen.getByRole('button', { name: 'Unlink' }) as HTMLButtonElement;
const reopen = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open modal' }));
};

beforeEach(() => {
  actions.link.mockReset();
  actions.unlink.mockReset();
});

describe('speaker account link state in the session modal (#2001 round 2)', () => {
  it('Link, close and reopen: still linked and Unlink enabled; Unlink, close and reopen: not linked', async () => {
    actions.link.mockResolvedValue({
      ok: true,
      linked: true,
      clerkUserId: 'user_ada',
      eventSlug: 'ata-2026',
      message: 'Linked. The speaker\'s profile details now show on public speaker pages.',
    });
    actions.unlink.mockResolvedValue({
      ok: true,
      linked: false,
      clerkUserId: null,
      eventSlug: 'ata-2026',
      message: 'Unlinked. Public speaker pages show the imported details again.',
    });
    render(createElement(ScheduleHarness));
    expect(unlinkButton().disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Account email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(unlinkButton().disabled).toBe(false));
    expect(actions.link).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      email: 'ada@example.com',
      expectedSpeakerName: 'Ada Lovelace',
    });

    reopen();
    expect(unlinkButton().disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toBe(
      'Linked to an account. Their profile details show on public speaker pages.',
    );

    fireEvent.click(unlinkButton());
    await waitFor(() => expect(unlinkButton().disabled).toBe(true));
    // #2001 round 3: Unlink carries the speaker and the account the organizer saw.
    expect(actions.unlink).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      expectedSpeakerName: 'Ada Lovelace',
      expectedClerkUserId: 'user_ada',
    });
    reopen();
    expect(unlinkButton().disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('Not linked to an account.');
  });

  it('a failed link leaves the state unchanged', async () => {
    actions.link.mockResolvedValue({ ok: false, error: 'No account has verified that email yet.' });
    render(createElement(ScheduleHarness));
    fireEvent.change(screen.getByLabelText('Account email'), {
      target: { value: 'nobody@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('No account has verified that email yet.'),
    );
    reopen();
    expect(unlinkButton().disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('Not linked to an account.');
  });
});

describe('modalSpeakerAccountId (#2001 round 3)', () => {
  it("reads the session list, not the modal's own session object", () => {
    const stale = { id: 'sess_1', speakerClerkUserId: null as string | null };
    expect(modalSpeakerAccountId([{ id: 'sess_1', speakerClerkUserId: 'user_ada' }], stale)).toBe(
      'user_ada',
    );
    expect(
      modalSpeakerAccountId([{ id: 'sess_1', speakerClerkUserId: null }], {
        id: 'sess_1',
        speakerClerkUserId: 'user_ada',
      }),
    ).toBeNull();
    expect(modalSpeakerAccountId([], { id: 'sess_9', speakerClerkUserId: 'user_x' })).toBe('user_x');
    expect(modalSpeakerAccountId([], undefined)).toBeUndefined();
  });
});

describe('withSpeakerAccountLink', () => {
  it('sets the account on the matching session only, and keeps other sessions as the same objects', () => {
    const ada = { id: 'sess_1', speakerClerkUserId: null as string | null };
    const grace = { id: 'sess_2', speakerClerkUserId: 'user_grace' };
    expect(withSpeakerAccountLink(ada, 'sess_1', 'user_ada')).toEqual({
      id: 'sess_1',
      speakerClerkUserId: 'user_ada',
    });
    expect(withSpeakerAccountLink(grace, 'sess_1', 'user_ada')).toBe(grace);
    expect(withSpeakerAccountLink(grace, 'sess_2', null)).toEqual({
      id: 'sess_2',
      speakerClerkUserId: null,
    });
  });
});
