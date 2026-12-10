/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2308: a thrown updateSubmissionPhoto must show a retryable error and
 * re-enable the headshot uploader. pending is cleared in finally.
 *
 * Vitest include is tests/unit/**\/*.test.ts (vitest.config.ts). This file
 * is .test.ts so the suite collects it. The body uses createElement only.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  updateSubmissionPhoto: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@/app/(public)/speaker/actions', () => ({
  updateSubmissionPhoto: mocks.updateSubmissionPhoto,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

vi.mock('@/components/uploadthing', () => ({
  UploadButton: ({
    onClientUploadComplete,
    content,
  }: {
    onClientUploadComplete?: (
      res: Array<{ url: string; serverData: { ok: boolean; url: string } }>
    ) => void;
    content?: {
      button?: (args: { ready: boolean; isUploading: boolean }) => string;
    };
  }) =>
    createElement(
      'button',
      {
        type: 'button',
        onClick: () =>
          onClientUploadComplete?.([
            {
              url: 'https://utfs.io/f/new-key',
              serverData: { ok: true, url: 'https://utfs.io/f/new-key' },
            },
          ]),
      },
      content?.button?.({ ready: true, isUploading: false }) ?? 'Upload'
    ),
}));

import { SpeakerHeadshotUploader } from '@/app/(public)/speaker/headshot-uploader';

const RETRYABLE =
  'Could not save your headshot. Check your connection and try again.';

describe('SpeakerHeadshotUploader save failure (#2308)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a retryable error and re-enables the control when saving throws', async () => {
    mocks.updateSubmissionPhoto.mockRejectedValue(new Error('db down'));

    render(
      createElement(SpeakerHeadshotUploader, {
        submissionId: 'sub_1',
        talkTitle: 'Opening keynote',
        photoUrl: null,
      })
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Add or replace your headshot' })
    );

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(RETRYABLE);
    });
    const button = screen.getByRole('button', {
      name: 'Add or replace your headshot',
    });
    expect(button.parentElement?.className ?? '').not.toContain(
      'pointer-events-none'
    );
    expect(button.parentElement?.getAttribute('aria-disabled')).not.toBe(
      'true'
    );
    expect(screen.getByText('No headshot yet.')).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(RETRYABLE);
  });
});
