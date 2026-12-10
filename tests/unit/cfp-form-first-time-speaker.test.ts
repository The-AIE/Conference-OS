/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  createCfpRequestId: vi.fn(),
  submitCfpProposal: vi.fn(),
}));

vi.mock('@/components/uploadthing', () => ({
  UploadButton: () => null,
}));

vi.mock('@/lib/cfp-validation', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as Record<string, unknown>),
    createCfpRequestId: mocks.createCfpRequestId,
  };
});

vi.mock('../../src/app/(public)/events/[eventSlug]/cfp/actions', () => ({
  submitCfpProposal: mocks.submitCfpProposal,
}));

import CfpForm from '../../src/app/(public)/events/[eventSlug]/cfp/cfp-form';

const event = {
  id: 'event-1',
  name: 'Test Summit',
  cfpOpen: true,
  cfpCloseDate: null,
  tracks: [],
};

const FIRST_TIME_LABEL = /I haven't spoken before/;
const VALID_VIDEO = 'https://video.example/talk-1';
const VALID_SLIDES = 'https://slides.example/deck-1';

function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function renderStepTwo() {
  render(createElement(CfpForm, { event }));
  change(/First Name/, 'Ada');
  change(/Last Name/, 'Lovelace');
  change(/Email Address/, 'ada@example.com');
  change(/Bio \(50\+ characters\)/, 'A'.repeat(60));
  change(/Organization/, 'Analytical Engines');
  change(/Job Title/, 'Programmer');
  change(/LinkedIn URL/, 'https://linkedin.example/ada');
  change(/or paste a link/, 'https://images.example/ada.jpg');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByRole('heading', { name: 'Talk Details' });
  change(/Talk Title/, 'Computing with engines');
  change(/Abstract \(100\+ characters\)/, 'B'.repeat(120));
  fireEvent.change(screen.getByLabelText(/Talk Format/), {
    target: { value: 'SESSION' },
  });
  fireEvent.change(screen.getByLabelText(/Experience Level/), {
    target: { value: 'BEGINNER' },
  });
}

async function goToLogistics() {
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByRole('heading', { name: 'Logistics & Final Details' });
}

async function submitProposal() {
  fireEvent.click(screen.getByLabelText(/I grant Test Summit/));
  fireEvent.click(screen.getByRole('button', { name: 'Submit Proposal' }));
  await screen.findByRole('heading', {
    name: 'Proposal Submitted Successfully',
  });
}

beforeEach(() => {
  mocks.createCfpRequestId.mockReset();
  mocks.createCfpRequestId.mockResolvedValue('request-id');
  mocks.submitCfpProposal.mockReset();
  mocks.submitCfpProposal.mockResolvedValue({ success: true, data: {} });
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
    '550e8400-e29b-41d4-a716-446655440000',
  );
});

describe('CFP first-time speaker past-talk URLs', () => {
  it.each([
    ['video URL', 'not-a-url', ''],
    ['slides URL', '', 'javascript:alert(1)'],
    ['both URLs', 'not-a-url', 'javascript:alert(1)'],
  ])(
    'advances with one Next click after hiding an invalid %s',
    async (_case, videoUrl, slidesUrl) => {
      await renderStepTwo();
      change(/Past talk recording URL/, videoUrl);
      change(/Past slides URL/, slidesUrl);

      fireEvent.click(screen.getByLabelText(FIRST_TIME_LABEL));
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));

      await screen.findByRole('heading', { name: 'Logistics & Final Details' });
      expect(screen.queryByLabelText(/Past talk recording URL/)).toBeNull();
      expect(screen.queryByLabelText(/Past slides URL/)).toBeNull();
    },
  );

  it.each([
    ['malformed', 'not-a-url', /Video URL must be a valid HTTP\(S\) address/],
    ['unsafe', 'https://user:secret@video.example/talk', /Video URL cannot contain credentials/],
    ['over-length', `https://video.example/${'x'.repeat(2_050)}`, /Video URL must be 2,048 characters or fewer/],
    ['non-HTTP(S)', 'ftp://video.example/talk', /Video URL must use HTTP or HTTPS/],
  ])('keeps a visible %s URL invalid and focused', async (_case, value, message) => {
    await renderStepTwo();
    change(/Past talk recording URL/, value);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByText(message)).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByLabelText(/Past talk recording URL/),
    );
    expect(screen.getByRole('heading', { name: 'Talk Details' })).not.toBeNull();
  });

  it('keeps empty and whitespace-only visible URLs optional', async () => {
    await renderStepTwo();
    change(/Past talk recording URL/, '   ');
    change(/Past slides URL/, '');
    await goToLogistics();
  });

  it('focuses video first when both URLs fail and slides when it alone fails', async () => {
    await renderStepTwo();
    change(/Past talk recording URL/, 'bad-video');
    change(/Past slides URL/, 'bad-slides');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(/Video URL must be a valid HTTP\(S\) address/);
    expect(document.activeElement).toBe(screen.getByLabelText(/Past talk recording URL/));

    change(/Past talk recording URL/, VALID_VIDEO);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText(/Past slides URL/));
    });
  });

  it('removes only URL errors and restores exact drafts across two hide cycles', async () => {
    await renderStepTwo();
    const videoDraft = 'not-a-url';
    const slidesDraft = 'javascript:alert(1)';
    change(/Past talk recording URL/, videoDraft);
    change(/Past slides URL/, slidesDraft);
    change(/Speaker Notes/, 'x'.repeat(5_001));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(/Video URL must be a valid HTTP\(S\) address/);
    expect(document.activeElement).toBe(screen.getByLabelText(/Speaker Notes/));

    for (let cycle = 0; cycle < 2; cycle += 1) {
      fireEvent.click(screen.getByLabelText(FIRST_TIME_LABEL));
      expect(screen.queryByLabelText(/Past talk recording URL/)).toBeNull();
      expect(screen.queryByLabelText(/Past slides URL/)).toBeNull();
      expect(screen.queryByText(/Video URL must/)).toBeNull();
      expect(screen.queryByText(/Slides URL must/)).toBeNull();
      expect(screen.getByText(/Must be 5,000 characters or fewer/)).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByLabelText(/Speaker Notes/));
      });
      expect(screen.getByRole('heading', { name: 'Talk Details' })).not.toBeNull();

      fireEvent.click(screen.getByLabelText(FIRST_TIME_LABEL));
      expect((screen.getByLabelText(/Past talk recording URL/) as HTMLInputElement).value).toBe(
        videoDraft,
      );
      expect((screen.getByLabelText(/Past slides URL/) as HTMLInputElement).value).toBe(
        slidesDraft,
      );
      expect((screen.getByLabelText(/Speaker Notes/) as HTMLTextAreaElement).value).toBe(
        'x'.repeat(5_001),
      );
    }

    change(/Speaker Notes/, 'Fixed');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(/Video URL must be a valid HTTP\(S\) address/);
    expect(document.activeElement).toBe(screen.getByLabelText(/Past talk recording URL/));
    expect(screen.getByRole('heading', { name: 'Talk Details' })).not.toBeNull();
  });

  it('excludes hidden URL drafts from request-id and submission payloads', async () => {
    await renderStepTwo();
    change(/Past talk recording URL/, 'not-a-url');
    change(/Past slides URL/, 'javascript:alert(1)');
    fireEvent.click(screen.getByLabelText(FIRST_TIME_LABEL));
    await goToLogistics();
    await submitProposal();

    expect(mocks.createCfpRequestId).toHaveBeenCalledTimes(1);
    expect(mocks.submitCfpProposal).toHaveBeenCalledTimes(1);
    const requestPayload = mocks.createCfpRequestId.mock.calls[0][1];
    const submissionPayload = mocks.submitCfpProposal.mock.calls[0][2];
    expect(requestPayload.videoUrl).toBeUndefined();
    expect(requestPayload.slidesUrl).toBeUndefined();
    expect(submissionPayload.videoUrl).toBeUndefined();
    expect(submissionPayload.slidesUrl).toBeUndefined();
    expect('videoUrl' in requestPayload).toBe(false);
    expect('slidesUrl' in requestPayload).toBe(false);
    expect('videoUrl' in submissionPayload).toBe(false);
    expect('slidesUrl' in submissionPayload).toBe(false);
    expect(JSON.stringify(requestPayload)).not.toContain('not-a-url');
    expect(JSON.stringify(requestPayload)).not.toContain('javascript:alert(1)');
    expect(JSON.stringify(submissionPayload)).not.toContain('not-a-url');
    expect(JSON.stringify(submissionPayload)).not.toContain('javascript:alert(1)');
  });

  it('submits restored valid URLs unchanged through the real form path', async () => {
    await renderStepTwo();
    change(/Past talk recording URL/, VALID_VIDEO);
    change(/Past slides URL/, VALID_SLIDES);
    fireEvent.click(screen.getByLabelText(FIRST_TIME_LABEL));
    fireEvent.click(screen.getByLabelText(FIRST_TIME_LABEL));
    await goToLogistics();
    await submitProposal();

    expect(mocks.createCfpRequestId).toHaveBeenCalledTimes(1);
    expect(mocks.submitCfpProposal).toHaveBeenCalledTimes(1);
    expect(mocks.submitCfpProposal.mock.calls[0][2]).toMatchObject({
      videoUrl: VALID_VIDEO,
      slidesUrl: VALID_SLIDES,
    });
  });
});
